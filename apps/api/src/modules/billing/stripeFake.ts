// In-process Stripe fake (foundation §6.9 STRIPE_FAKE, §9.2c). Used by tests (and would be
// used by e2e/STRIPE_FAKE=true) so the checkout/portal/customer-creation paths never hit the
// network. `webhooks.constructEvent` is intentionally delegated to the *real* Stripe SDK
// instance: signature verification/generation is pure local HMAC crypto (no network call), so
// tests exercise the real verification code path against `stripe.webhooks.generateTestHeaderString`
// fixtures while everything else stays offline.
import Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import type { StripeClient } from './stripeClient';

export function createStripeFake(opts: { webhookSecret: string }): StripeClient {
  const local = new Stripe('sk_test_fake', { apiVersion: '2026-06-24.dahlia' });

  return {
    checkout: {
      sessions: {
        async create(params) {
          const id = `cs_fake_${randomUUID()}`;
          return {
            id,
            object: 'checkout.session',
            url: `https://fake-checkout.test/session/${id}`,
            client_reference_id: params.client_reference_id ?? null,
            customer: (params.customer as string) ?? `cus_fake_${randomUUID()}`,
          } as unknown as Stripe.Checkout.Session;
        },
      },
    },
    billingPortal: {
      sessions: {
        async create(params) {
          const id = `bps_fake_${randomUUID()}`;
          return {
            id,
            object: 'billing_portal.session',
            url: `https://fake-billing-portal.test/session/${id}`,
            customer: params.customer,
          } as unknown as Stripe.BillingPortal.Session;
        },
      },
    },
    customers: {
      async create(params) {
        const id = `cus_fake_${randomUUID()}`;
        return {
          id,
          object: 'customer',
          email: params.email ?? null,
          metadata: params.metadata ?? {},
        } as unknown as Stripe.Customer;
      },
    },
    webhooks: {
      constructEvent: (payload, signature, secret) =>
        local.webhooks.constructEvent(payload, signature, secret ?? opts.webhookSecret),
    },
  };
}
