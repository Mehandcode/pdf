import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authedRequest, closeTestApp, makeTestApp, registerTestUser, type TestApp } from '../../test/helpers';

describe('billing', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await makeTestApp();
  });

  afterEach(async () => {
    await closeTestApp(t);
  });

  it('creates a checkout session (fake Stripe) returning a URL', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject(
      authedRequest(session, { method: 'POST', url: '/api/billing/checkout' }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().url).toMatch(/^https:\/\//);
  });

  it('404s the billing portal for a user with no Stripe customer yet', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject(
      authedRequest(session, { method: 'POST', url: '/api/billing/portal' }),
    );
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('GET /subscription reflects the free default for a new user', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject({
      method: 'GET',
      url: '/api/billing/subscription',
      cookies: { sid: session.sid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      plan: 'free',
      status: 'none',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
  });
});
