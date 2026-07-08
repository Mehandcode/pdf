import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '@pdfsuite/shared';
import { billingAccounts } from '../../db/schema';
import { authedRequest, closeTestApp, makeTestApp, registerTestUser, type TestApp } from '../../test/helpers';

/** Directly flips a test user's billing row to an active premium plan (no Stripe round-trip needed). */
async function promoteToPremium(t: TestApp, userId: string): Promise<void> {
  await t.dbHandle.db
    .update(billingAccounts)
    .set({ plan: 'premium', status: 'active', currentPeriodEnd: null })
    .where(eq(billingAccounts.userId, userId));
}

describe('entitlements', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await makeTestApp();
  });

  afterEach(async () => {
    await closeTestApp(t);
  });

  it('GET /me reflects free-plan limits for a new user', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject({
      method: 'GET',
      url: '/api/entitlements/me',
      cookies: { sid: session.sid },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.plan).toBe('free');
    expect(body.limits.maxProjects).toBe(PLAN_LIMITS.free.maxProjects);
    expect(body.usage.exportsThisPeriod).toBe(0);
  });

  it('consume atomically increments and blocks at the free-plan cap', async () => {
    const { session } = await registerTestUser(t.app);
    const cap = PLAN_LIMITS.free.comparisonsPerMonth;

    for (let i = 0; i < cap; i += 1) {
      const res = await t.app.inject(
        authedRequest(session, {
          method: 'POST',
          url: '/api/entitlements/consume',
          payload: { metric: 'comparison' },
        }),
      );
      expect(res.statusCode).toBe(200);
      expect(res.json().remaining).toBe(cap - (i + 1));
    }

    const blocked = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'comparison' },
      }),
    );
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('LIMIT_EXCEEDED');
  });

  it('consume is race-safe under concurrent parallel calls (never exceeds the cap)', async () => {
    const { session } = await registerTestUser(t.app);
    const cap = PLAN_LIMITS.free.exportsPerMonth;

    const results = await Promise.all(
      Array.from({ length: cap + 5 }, () =>
        t.app.inject(
          authedRequest(session, {
            method: 'POST',
            url: '/api/entitlements/consume',
            payload: { metric: 'export' },
          }),
        ),
      ),
    );

    const allowed = results.filter((r) => r.statusCode === 200);
    const blocked = results.filter((r) => r.statusCode === 403);
    expect(allowed.length).toBe(cap);
    expect(blocked.length).toBe(5);
  });

  it('consume compress hits the free-plan cap (3) then blocks with LIMIT_EXCEEDED', async () => {
    const { session } = await registerTestUser(t.app);
    const cap = PLAN_LIMITS.free.compressionsPerMonth;

    for (let i = 0; i < cap; i += 1) {
      const res = await t.app.inject(
        authedRequest(session, {
          method: 'POST',
          url: '/api/entitlements/consume',
          payload: { metric: 'compress' },
        }),
      );
      expect(res.statusCode).toBe(200);
      expect(res.json().remaining).toBe(cap - (i + 1));
    }

    const blocked = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'compress' },
      }),
    );
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('LIMIT_EXCEEDED');
  });

  it('consume ocr with an explicit count sums pages toward the free-plan cap (10)', async () => {
    const { session } = await registerTestUser(t.app);

    const first = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'ocr', count: 6 },
      }),
    );
    expect(first.statusCode).toBe(200);
    expect(first.json().remaining).toBe(4);

    // 6 + 6 = 12 > cap 10 -> rejected, and the counter must NOT have been bumped.
    const overCap = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'ocr', count: 6 },
      }),
    );
    expect(overCap.statusCode).toBe(403);
    expect(overCap.json().error.code).toBe('LIMIT_EXCEEDED');

    const second = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'ocr', count: 4 },
      }),
    );
    expect(second.statusCode).toBe(200);
    expect(second.json().remaining).toBe(0);
  });

  it('rejects a single ocr count that alone exceeds the cap, even as the very first call', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'ocr', count: 15 },
      }),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('LIMIT_EXCEEDED');
  });

  it('rejects count > 1 for export/comparison with 400 VALIDATION', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'export', count: 2 },
      }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('premium plan has unlimited compress/ocr (no cap enforced)', async () => {
    const { session, userId } = await registerTestUser(t.app);
    await promoteToPremium(t, userId);

    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'ocr', count: 200 },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().remaining).toBe(-1);

    const compressRes = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'compress' },
      }),
    );
    expect(compressRes.statusCode).toBe(200);
    expect(compressRes.json().remaining).toBe(-1);
  });

  it('GET /me echoes the new limits and usage fields', async () => {
    const { session } = await registerTestUser(t.app);

    await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'ocr', count: 3 },
      }),
    );
    await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/entitlements/consume',
        payload: { metric: 'compress' },
      }),
    );

    const res = await t.app.inject({
      method: 'GET',
      url: '/api/entitlements/me',
      cookies: { sid: session.sid },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.limits.compressionsPerMonth).toBe(PLAN_LIMITS.free.compressionsPerMonth);
    expect(body.limits.ocrPagesPerMonth).toBe(PLAN_LIMITS.free.ocrPagesPerMonth);
    expect(body.limits.premiumFeatures).toEqual([]);
    expect(body.usage.compressionsThisPeriod).toBe(1);
    expect(body.usage.ocrPagesThisPeriod).toBe(3);
  });
});
