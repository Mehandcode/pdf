// makeTestApp(): fresh PGlite + runMigrations + stripe mock + inject helpers (foundation §9.2).
// One instance per test file — parallel-safe because nothing is shared.
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '../app';
import { createDb, type DbHandle } from '../db/client';
import { runMigrations } from '../db/migrate';
import { loadEnv, type Env } from '../env';
import { createStripeFake } from '../modules/billing/stripeFake';
import type { StripeClient } from '../modules/billing/stripeClient';

export const TEST_APP_ORIGIN = 'http://localhost:5173';

export function testEnv(overrides: Partial<Record<string, string>> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'pglite://memory',
    APP_ORIGIN: TEST_APP_ORIGIN,
    LOG_LEVEL: 'silent',
    MIGRATE_ON_START: 'false',
    SESSION_TTL_DAYS: '30',
    STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
    STRIPE_SECRET_KEY: 'sk_test_fake',
    STRIPE_PRICE_PREMIUM_MONTHLY: 'price_test_premium',
    STRIPE_FAKE: 'true',
    ...overrides,
  });
}

export interface TestApp {
  app: FastifyInstance;
  dbHandle: DbHandle;
  env: Env;
  stripe: StripeClient;
}

export async function makeTestApp(opts?: { stripe?: StripeClient; envOverrides?: Partial<Record<string, string>> }): Promise<TestApp> {
  const env = testEnv(opts?.envOverrides);
  const dbHandle = createDb(env);
  await runMigrations(dbHandle);

  const stripe = opts?.stripe ?? createStripeFake({ webhookSecret: env.STRIPE_WEBHOOK_SECRET });
  const app = await buildApp({ db: dbHandle.db, stripe, env });
  await app.ready();

  return { app, dbHandle, env, stripe };
}

export async function closeTestApp(t: TestApp): Promise<void> {
  await t.app.close();
  await t.dbHandle.close();
}

/** Convenience wrapper: adds the Origin header every non-GET request needs (§6.3). */
export function withOrigin(opts: InjectOptions): InjectOptions {
  return { ...opts, headers: { origin: TEST_APP_ORIGIN, ...opts.headers } };
}

export interface AuthedSession {
  sid: string;
  csrf: string;
}

/** Extracts the session/csrf cookies from a register/login response for use in later requests. */
export function extractSession(response: { cookies: Array<{ name: string; value: string }> }): AuthedSession {
  const sid = response.cookies.find((c) => c.name === 'sid')?.value;
  const csrf = response.cookies.find((c) => c.name === 'csrf')?.value;
  if (!sid || !csrf) {
    throw new Error('Response did not set session cookies.');
  }
  return { sid, csrf };
}

/** Builds inject() options for an authenticated, CSRF-safe non-GET request. */
export function authedRequest(session: AuthedSession, opts: InjectOptions): InjectOptions {
  return {
    ...opts,
    cookies: { sid: session.sid, csrf: session.csrf },
    headers: { origin: TEST_APP_ORIGIN, 'x-csrf-token': session.csrf, ...opts.headers },
  };
}

export interface MultipartField {
  name: string;
  value: string;
}

export interface MultipartFilePart {
  name: string;
  filename: string;
  contentType: string;
  content: Buffer;
}

/** Hand-builds a multipart/form-data body (no `form-data` npm dependency needed). Field parts
 * are written before the file part so @fastify/multipart's `file.fields` already contains them
 * by the time the file part resolves — see routes.ts. */
export function buildMultipart(
  fields: MultipartField[],
  file: MultipartFilePart,
): { body: Buffer; contentType: string } {
  const boundary = `----pdfsuiteTestBoundary${Math.random().toString(36).slice(2)}`;
  const parts: Buffer[] = [];

  for (const field of fields) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${field.name}"\r\n\r\n${field.value}\r\n`,
        'utf8',
      ),
    );
  }

  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      'utf8',
    ),
    file.content,
    Buffer.from('\r\n', 'utf8'),
  );

  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function registerTestUser(
  app: FastifyInstance,
  overrides?: Partial<{ email: string; password: string; displayName: string }>,
): Promise<{ session: AuthedSession; userId: string; email: string }> {
  const email = overrides?.email ?? `user-${Math.random().toString(36).slice(2)}@example.com`;
  const password = overrides?.password ?? 'correct-horse-battery-staple';
  const displayName = overrides?.displayName ?? 'Test User';

  const res = await app.inject(
    withOrigin({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password, displayName },
    }),
  );
  if (res.statusCode !== 201) {
    throw new Error(`Register failed: ${res.statusCode} ${res.body}`);
  }
  const session = extractSession(res);
  const userId = res.json().user.id as string;
  return { session, userId, email };
}
