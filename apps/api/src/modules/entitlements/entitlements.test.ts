import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '@pdfsuite/shared';
import { authedRequest, closeTestApp, makeTestApp, registerTestUser, type TestApp } from '../../test/helpers';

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
});
