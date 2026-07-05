import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestApp, makeTestApp, registerTestUser, TEST_APP_ORIGIN, withOrigin, type TestApp } from '../../test/helpers';

describe('auth', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await makeTestApp();
  });

  afterEach(async () => {
    await closeTestApp(t);
  });

  it('registers a new user, creates a free billing account, and logs them in', async () => {
    const res = await t.app.inject(
      withOrigin({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: 'alice@example.com', password: 'correct-horse-battery', displayName: 'Alice' },
      }),
    );
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.email).toBe('alice@example.com');
    expect(res.cookies.find((c) => c.name === 'sid')).toBeDefined();
    expect(res.cookies.find((c) => c.name === 'csrf')).toBeDefined();

    const entitlements = await t.app.inject(
      withOrigin({
        method: 'GET',
        url: '/api/entitlements/me',
        cookies: { sid: res.cookies.find((c) => c.name === 'sid')!.value },
      }),
    );
    expect(entitlements.statusCode).toBe(200);
    expect(entitlements.json().plan).toBe('free');
    expect(entitlements.json().status).toBe('none');
  });

  it('rejects duplicate email registration with 409 CONFLICT', async () => {
    await registerTestUser(t.app, { email: 'dup@example.com' });
    const res = await t.app.inject(
      withOrigin({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: 'DUP@example.com', password: 'correct-horse-battery', displayName: 'Dup' },
      }),
    );
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CONFLICT');
  });

  it('logs in with correct credentials and rejects wrong password with the same message', async () => {
    await registerTestUser(t.app, { email: 'bob@example.com', password: 'correct-horse-battery' });

    const good = await t.app.inject(
      withOrigin({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'bob@example.com', password: 'correct-horse-battery' },
      }),
    );
    expect(good.statusCode).toBe(200);

    const badPassword = await t.app.inject(
      withOrigin({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'bob@example.com', password: 'wrong-password' },
      }),
    );
    expect(badPassword.statusCode).toBe(401);

    const unknownEmail = await t.app.inject(
      withOrigin({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'nobody@example.com', password: 'wrong-password' },
      }),
    );
    expect(unknownEmail.statusCode).toBe(401);
    expect(unknownEmail.json().error.message).toBe(badPassword.json().error.message);
  });

  it('GET /api/auth/me requires a session', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('AUTH_REQUIRED');
  });

  it('logout clears the session so /me subsequently 401s', async () => {
    const { session } = await registerTestUser(t.app);

    const logout = await t.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { sid: session.sid, csrf: session.csrf },
      headers: { origin: TEST_APP_ORIGIN, 'x-csrf-token': session.csrf },
    });
    expect(logout.statusCode).toBe(204);

    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { sid: session.sid },
    });
    expect(me.statusCode).toBe(401);
  });

  it('rejects non-GET requests without a matching Origin header (CSRF)', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'x@example.com', password: 'whatever' },
      // no origin header
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('CSRF');
  });

  it('rejects authenticated non-GET requests missing the X-CSRF-Token header', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { sid: session.sid, csrf: session.csrf },
      headers: { origin: TEST_APP_ORIGIN }, // missing x-csrf-token
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('CSRF');
  });

  it('rate-limits rapid login attempts from the same IP (429)', async () => {
    const attempts = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        t.app.inject(
          withOrigin({
            method: 'POST',
            url: '/api/auth/login',
            payload: { email: `nobody${i}@example.com`, password: 'whatever-password' },
          }),
        ),
      ),
    );
    const statuses = attempts.map((r) => r.statusCode);
    expect(statuses.some((s) => s === 429)).toBe(true);
  });
});
