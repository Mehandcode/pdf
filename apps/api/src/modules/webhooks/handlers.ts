// Idempotent per-event-type handlers mutating billing_accounts (foundation §6.4 table).
// Each handler enforces the out-of-order guard: an event older than the account's
// `last_stripe_event_at` is skipped rather than applied.
import type Stripe from 'stripe';
import { eq } from 'drizzle-orm';
import type { SubscriptionStatus } from '@pdfsuite/shared';
import type { Db } from '../../db/client';
import { billingAccounts } from '../../db/schema';

const KNOWN_STATUSES = new Set<SubscriptionStatus>([
  'none',
  'active',
  'trialing',
  'past_due',
  'canceled',
  'incomplete',
  'unpaid',
]);

const PREMIUM_STATUSES = new Set<SubscriptionStatus>(['active', 'trialing', 'past_due']);

/** §10 R4: unknown Stripe statuses (paused, incomplete_expired…) map to 'unpaid' — the
 * closest non-premium equivalent our enum supports. */
function mapStripeStatus(raw: string): SubscriptionStatus {
  return KNOWN_STATUSES.has(raw as SubscriptionStatus) ? (raw as SubscriptionStatus) : 'unpaid';
}

function customerIdOf(customer: string | Stripe.Customer | Stripe.DeletedCustomer | null): string | null {
  if (!customer) return null;
  return typeof customer === 'string' ? customer : customer.id;
}

export type HandlerResult = 'processed' | 'skipped';

async function loadBillingByUserId(db: Db, userId: string) {
  const rows = await db.select().from(billingAccounts).where(eq(billingAccounts.userId, userId)).limit(1);
  return rows[0] ?? null;
}

async function loadBillingByCustomerId(db: Db, customerId: string) {
  const rows = await db
    .select()
    .from(billingAccounts)
    .where(eq(billingAccounts.stripeCustomerId, customerId))
    .limit(1);
  return rows[0] ?? null;
}

/** Returns false (skip) if `eventCreated` is not newer than the account's last-applied event. */
function passesOutOfOrderGuard(lastStripeEventAt: Date | null, eventCreated: Date): boolean {
  if (!lastStripeEventAt) return true;
  return eventCreated.getTime() > lastStripeEventAt.getTime();
}

export async function handleStripeEvent(db: Db, event: Stripe.Event): Promise<HandlerResult> {
  const eventCreated = new Date(event.created * 1000);

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      const userId = session.client_reference_id;
      if (!userId) return 'skipped';

      const billing = await loadBillingByUserId(db, userId);
      if (!billing) return 'skipped';
      if (!passesOutOfOrderGuard(billing.lastStripeEventAt, eventCreated)) return 'skipped';

      const customerId = customerIdOf(session.customer);
      const subscriptionId =
        typeof session.subscription === 'string' ? session.subscription : (session.subscription?.id ?? null);

      await db
        .update(billingAccounts)
        .set({
          stripeCustomerId: customerId ?? billing.stripeCustomerId,
          stripeSubscriptionId: subscriptionId ?? billing.stripeSubscriptionId,
          plan: 'premium',
          status: 'active',
          lastStripeEventAt: eventCreated,
          updatedAt: new Date(),
        })
        .where(eq(billingAccounts.userId, userId));
      return 'processed';
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = customerIdOf(sub.customer);
      if (!customerId) return 'skipped';

      const billing = await loadBillingByCustomerId(db, customerId);
      if (!billing) return 'skipped';
      if (!passesOutOfOrderGuard(billing.lastStripeEventAt, eventCreated)) return 'skipped';

      const status = mapStripeStatus(sub.status);
      const plan = PREMIUM_STATUSES.has(status) ? 'premium' : 'free';
      const periodEndUnix = sub.items?.data?.[0]?.current_period_end;
      const currentPeriodEnd = typeof periodEndUnix === 'number' ? new Date(periodEndUnix * 1000) : null;

      await db
        .update(billingAccounts)
        .set({
          stripeSubscriptionId: sub.id,
          plan,
          status,
          currentPeriodEnd,
          cancelAtPeriodEnd: sub.cancel_at_period_end,
          lastStripeEventAt: eventCreated,
          updatedAt: new Date(),
        })
        .where(eq(billingAccounts.userId, billing.userId));
      return 'processed';
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = customerIdOf(sub.customer);
      if (!customerId) return 'skipped';

      const billing = await loadBillingByCustomerId(db, customerId);
      if (!billing) return 'skipped';
      if (!passesOutOfOrderGuard(billing.lastStripeEventAt, eventCreated)) return 'skipped';

      await db
        .update(billingAccounts)
        .set({
          plan: 'free',
          status: 'canceled',
          cancelAtPeriodEnd: false,
          lastStripeEventAt: eventCreated,
          updatedAt: new Date(),
        })
        .where(eq(billingAccounts.userId, billing.userId));
      return 'processed';
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = customerIdOf(invoice.customer);
      if (!customerId) return 'skipped';

      const billing = await loadBillingByCustomerId(db, customerId);
      if (!billing) return 'skipped';
      if (!passesOutOfOrderGuard(billing.lastStripeEventAt, eventCreated)) return 'skipped';

      await db
        .update(billingAccounts)
        .set({ status: 'past_due', lastStripeEventAt: eventCreated, updatedAt: new Date() })
        .where(eq(billingAccounts.userId, billing.userId));
      return 'processed';
    }

    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = customerIdOf(invoice.customer);
      if (!customerId) return 'skipped';

      const billing = await loadBillingByCustomerId(db, customerId);
      if (!billing) return 'skipped';
      if (!passesOutOfOrderGuard(billing.lastStripeEventAt, eventCreated)) return 'skipped';

      const currentPeriodEnd =
        typeof invoice.period_end === 'number' ? new Date(invoice.period_end * 1000) : billing.currentPeriodEnd;

      await db
        .update(billingAccounts)
        .set({ status: 'active', currentPeriodEnd, lastStripeEventAt: eventCreated, updatedAt: new Date() })
        .where(eq(billingAccounts.userId, billing.userId));
      return 'processed';
    }

    default:
      return 'skipped';
  }
}
