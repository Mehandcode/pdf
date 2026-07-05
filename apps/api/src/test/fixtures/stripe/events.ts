// Stripe webhook event fixtures (foundation §9.2b). Built as plain objects and signed at test
// time via `stripe.webhooks.generateTestHeaderString` — this exercises the real verification
// code path (`stripe.webhooks.constructEvent`) without the Stripe CLI or network.
import Stripe from 'stripe';

let eventCounter = 0;
function nextEventId(): string {
  eventCounter += 1;
  return `evt_test_${eventCounter}_${Math.random().toString(36).slice(2)}`;
}

function baseEvent(type: string, object: unknown, createdAt: Date = new Date()) {
  return {
    id: nextEventId(),
    object: 'event',
    type,
    created: Math.floor(createdAt.getTime() / 1000),
    data: { object },
  };
}

export function checkoutSessionCompleted(opts: {
  userId: string;
  customerId: string;
  subscriptionId: string;
  createdAt?: Date;
}) {
  return baseEvent(
    'checkout.session.completed',
    {
      id: `cs_test_${Math.random().toString(36).slice(2)}`,
      object: 'checkout.session',
      client_reference_id: opts.userId,
      customer: opts.customerId,
      subscription: opts.subscriptionId,
    },
    opts.createdAt,
  );
}

export function subscriptionEvent(
  type: 'customer.subscription.created' | 'customer.subscription.updated' | 'customer.subscription.deleted',
  opts: {
    subscriptionId: string;
    customerId: string;
    status: string;
    currentPeriodEnd: Date;
    cancelAtPeriodEnd?: boolean;
    createdAt?: Date;
  },
) {
  return baseEvent(
    type,
    {
      id: opts.subscriptionId,
      object: 'subscription',
      customer: opts.customerId,
      status: opts.status,
      cancel_at_period_end: opts.cancelAtPeriodEnd ?? false,
      items: {
        object: 'list',
        data: [
          {
            id: `si_${Math.random().toString(36).slice(2)}`,
            current_period_end: Math.floor(opts.currentPeriodEnd.getTime() / 1000),
            current_period_start: Math.floor(Date.now() / 1000) - 3600,
          },
        ],
      },
    },
    opts.createdAt,
  );
}

export function invoicePaymentFailed(opts: { customerId: string; createdAt?: Date }) {
  return baseEvent(
    'invoice.payment_failed',
    { id: `in_${Math.random().toString(36).slice(2)}`, object: 'invoice', customer: opts.customerId },
    opts.createdAt,
  );
}

export function invoicePaid(opts: { customerId: string; periodEnd: Date; createdAt?: Date }) {
  return baseEvent(
    'invoice.paid',
    {
      id: `in_${Math.random().toString(36).slice(2)}`,
      object: 'invoice',
      customer: opts.customerId,
      period_end: Math.floor(opts.periodEnd.getTime() / 1000),
    },
    opts.createdAt,
  );
}

/** Signs a fixture payload with the given webhook secret, producing a valid Stripe-Signature header. */
export function signPayload(payload: unknown, secret: string): { rawBody: string; signature: string } {
  const rawBody = JSON.stringify(payload);
  const stripe = new Stripe('sk_test_fake', { apiVersion: '2026-06-24.dahlia' });
  const signature = stripe.webhooks.generateTestHeaderString({ payload: rawBody, secret });
  return { rawBody, signature };
}
