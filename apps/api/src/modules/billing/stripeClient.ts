// The minimal Stripe surface the API uses. Defining our own narrow interface (rather than
// depending on the full `Stripe` instance type everywhere) keeps the DI seam easy to mock in
// tests and easy to fulfil with `stripeFake.ts` in e2e (§9.2).
import Stripe from 'stripe';
import type { Env } from '../../env';

export interface StripeClient {
  checkout: {
    sessions: {
      create(params: Stripe.Checkout.SessionCreateParams): Promise<Stripe.Checkout.Session>;
    };
  };
  billingPortal: {
    sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): Promise<Stripe.BillingPortal.Session>;
    };
  };
  customers: {
    create(params: Stripe.CustomerCreateParams): Promise<Stripe.Customer>;
  };
  webhooks: {
    constructEvent(payload: string | Buffer, signature: string, secret: string): Stripe.Event;
  };
}

export function createStripeClient(env: Pick<Env, 'STRIPE_SECRET_KEY'>): StripeClient {
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2026-06-24.dahlia' });
  return {
    checkout: { sessions: { create: (p) => stripe.checkout.sessions.create(p) } },
    billingPortal: { sessions: { create: (p) => stripe.billingPortal.sessions.create(p) } },
    customers: { create: (p) => stripe.customers.create(p) },
    webhooks: {
      constructEvent: (payload, signature, secret) =>
        stripe.webhooks.constructEvent(payload, signature, secret),
    },
  };
}
