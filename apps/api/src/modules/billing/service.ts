// Billing service: checkout/portal session creation, subscription read (foundation §5.3
// billing). GET /subscription reads only from our DB — never live Stripe (§5.3 note).
import { eq } from 'drizzle-orm';
import type { BillingDTO } from '@pdfsuite/shared';
import type { Db } from '../../db/client';
import type { Env } from '../../env';
import { billingAccounts } from '../../db/schema';
import { ApiError } from '../../plugins/errors';
import type { AuthUser } from '../auth/service';
import type { StripeClient } from './stripeClient';

async function loadBilling(db: Db, userId: string) {
  const rows = await db.select().from(billingAccounts).where(eq(billingAccounts.userId, userId)).limit(1);
  return rows[0];
}

export async function createCheckoutSession(
  db: Db,
  stripe: StripeClient,
  env: Pick<Env, 'APP_ORIGIN' | 'STRIPE_PRICE_PREMIUM_MONTHLY'>,
  user: AuthUser,
): Promise<{ url: string }> {
  const billing = await loadBilling(db, user.id);

  if (billing?.plan === 'premium' && ['active', 'trialing', 'past_due'].includes(billing.status)) {
    throw new ApiError('CONFLICT', 'You already have an active premium subscription.');
  }

  let customerId = billing?.stripeCustomerId ?? null;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      metadata: { userId: user.id },
    });
    customerId = customer.id;
    await db
      .update(billingAccounts)
      .set({ stripeCustomerId: customerId, updatedAt: new Date() })
      .where(eq(billingAccounts.userId, user.id));
  }

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    client_reference_id: user.id,
    line_items: [{ price: env.STRIPE_PRICE_PREMIUM_MONTHLY, quantity: 1 }],
    success_url: `${env.APP_ORIGIN}/billing/success`,
    cancel_url: `${env.APP_ORIGIN}/pricing`,
  });

  if (!session.url) {
    throw new ApiError('INTERNAL', 'Stripe did not return a checkout URL.');
  }
  return { url: session.url };
}

export async function createPortalSession(
  db: Db,
  stripe: StripeClient,
  env: Pick<Env, 'APP_ORIGIN'>,
  user: AuthUser,
): Promise<{ url: string }> {
  const billing = await loadBilling(db, user.id);
  if (!billing?.stripeCustomerId) {
    throw new ApiError('NOT_FOUND', 'No billing account found for this user.');
  }

  const session = await stripe.billingPortal.sessions.create({
    customer: billing.stripeCustomerId,
    return_url: `${env.APP_ORIGIN}/dashboard`,
  });

  return { url: session.url };
}

export async function getSubscription(db: Db, userId: string): Promise<BillingDTO> {
  const billing = await loadBilling(db, userId);
  if (!billing) {
    return { plan: 'free', status: 'none', currentPeriodEnd: null, cancelAtPeriodEnd: false };
  }
  return {
    plan: billing.plan as BillingDTO['plan'],
    status: billing.status as BillingDTO['status'],
    currentPeriodEnd: billing.currentPeriodEnd ? billing.currentPeriodEnd.toISOString() : null,
    cancelAtPeriodEnd: billing.cancelAtPeriodEnd,
  };
}
