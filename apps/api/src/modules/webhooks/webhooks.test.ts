import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestApp, makeTestApp, registerTestUser, type TestApp } from '../../test/helpers';
import {
  checkoutSessionCompleted,
  invoicePaymentFailed,
  signPayload,
  subscriptionEvent,
} from '../../test/fixtures/stripe/events';

describe('webhooks/stripe', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await makeTestApp();
  });

  afterEach(async () => {
    await closeTestApp(t);
  });

  async function postWebhook(payload: unknown) {
    const { rawBody, signature } = signPayload(payload, t.env.STRIPE_WEBHOOK_SECRET);
    return t.app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: rawBody,
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    });
  }

  async function subscriptionStatus(sid: string) {
    const res = await t.app.inject({ method: 'GET', url: '/api/billing/subscription', cookies: { sid } });
    return res.json();
  }

  it('flips a user to premium via checkout.session.completed + customer.subscription.created', async () => {
    const { session, userId } = await registerTestUser(t.app);
    const customerId = `cus_${randomUUID()}`;
    const subscriptionId = `sub_${randomUUID()}`;
    const periodEnd = new Date(Date.now() + 30 * 86_400_000);

    const checkoutRes = await postWebhook(
      checkoutSessionCompleted({ userId, customerId, subscriptionId }),
    );
    expect(checkoutRes.statusCode).toBe(200);

    const subRes = await postWebhook(
      subscriptionEvent('customer.subscription.created', {
        subscriptionId,
        customerId,
        status: 'active',
        currentPeriodEnd: periodEnd,
      }),
    );
    expect(subRes.statusCode).toBe(200);

    const status = await subscriptionStatus(session.sid);
    expect(status.plan).toBe('premium');
    expect(status.status).toBe('active');
  });

  it('replaying the same event id is a no-op (idempotency ledger)', async () => {
    const { userId, session } = await registerTestUser(t.app);
    const customerId = `cus_${randomUUID()}`;
    const subscriptionId = `sub_${randomUUID()}`;
    const event = checkoutSessionCompleted({ userId, customerId, subscriptionId });

    const first = await postWebhook(event);
    expect(first.statusCode).toBe(200);
    const afterFirst = await subscriptionStatus(session.sid);

    const second = await postWebhook(event); // same event.id
    expect(second.statusCode).toBe(200);
    const afterSecond = await subscriptionStatus(session.sid);

    expect(afterSecond).toEqual(afterFirst);
  });

  it('rejects an invalid/tampered signature with 400 and persists nothing', async () => {
    const { userId, session } = await registerTestUser(t.app);
    const payload = checkoutSessionCompleted({
      userId,
      customerId: `cus_${randomUUID()}`,
      subscriptionId: `sub_${randomUUID()}`,
    });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: JSON.stringify(payload),
      headers: {
        'content-type': 'application/json',
        'stripe-signature': 't=1,v1=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('WEBHOOK_SIGNATURE');

    const status = await subscriptionStatus(session.sid);
    expect(status.plan).toBe('free');
  });

  it('skips an out-of-order (older) event applied after a newer one', async () => {
    const { userId, session } = await registerTestUser(t.app);
    const customerId = `cus_${randomUUID()}`;
    const subscriptionId = `sub_${randomUUID()}`;
    const now = new Date();
    const earlier = new Date(now.getTime() - 60_000);

    await postWebhook(checkoutSessionCompleted({ userId, customerId, subscriptionId, createdAt: earlier }));
    await postWebhook(
      subscriptionEvent('customer.subscription.created', {
        subscriptionId,
        customerId,
        status: 'active',
        currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
        createdAt: now,
      }),
    );
    const afterNewer = await subscriptionStatus(session.sid);
    expect(afterNewer.plan).toBe('premium');

    // An older payment-failed event arriving late must not downgrade a since-confirmed active sub.
    const stale = await postWebhook({
      ...invoicePaymentFailed({ customerId, createdAt: earlier }),
    });
    expect(stale.statusCode).toBe(200);

    const afterStale = await subscriptionStatus(session.sid);
    expect(afterStale.status).toBe('active');
  });

  it('customer.subscription.deleted downgrades the user back to free', async () => {
    const { userId, session } = await registerTestUser(t.app);
    const customerId = `cus_${randomUUID()}`;
    const subscriptionId = `sub_${randomUUID()}`;
    const now = new Date();

    await postWebhook(checkoutSessionCompleted({ userId, customerId, subscriptionId, createdAt: now }));
    await postWebhook(
      subscriptionEvent('customer.subscription.created', {
        subscriptionId,
        customerId,
        status: 'active',
        currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
        createdAt: new Date(now.getTime() + 1000),
      }),
    );
    await postWebhook(
      subscriptionEvent('customer.subscription.deleted', {
        subscriptionId,
        customerId,
        status: 'canceled',
        currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
        createdAt: new Date(now.getTime() + 2000),
      }),
    );

    const status = await subscriptionStatus(session.sid);
    expect(status.plan).toBe('free');
    expect(status.status).toBe('canceled');
  });
});
