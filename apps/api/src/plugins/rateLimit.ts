// @fastify/rate-limit policies (foundation §6.5). Registered with `global: false` — routes opt
// in via `config: { rateLimit: <policy> }`. Keyed by session id when present, else IP.
import fp from 'fastify-plugin';
import rateLimit, { type RateLimitOptions } from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';

function sessionOrIpKey(req: FastifyRequest): string {
  return req.session?.id ?? req.ip;
}

function policy(max: number, timeWindow: string): RateLimitOptions {
  return { max, timeWindow, keyGenerator: sessionOrIpKey };
}

// Route-config policies (§6.5 table) — spread into a route's `config: { rateLimit }`.
export const RATE_LIMIT_POLICIES = {
  general: policy(120, '1 minute'),
  save: policy(30, '1 minute'),
  autosave: policy(12, '1 minute'),
  upload: policy(10, '1 hour'),
  download: policy(60, '1 minute'),
  consume: policy(30, '1 minute'),
  billing: policy(10, '1 hour'),
  // Per-IP half of the `auth` policy (5/min per IP); the per-email half (10/hour) is a second,
  // independent limiter — see `authEmailRateLimit` below, composed in the route's preHandler.
  authIp: policy(5, '1 minute'),
} as const;

export const rateLimitPlugin = fp(async function rateLimitPlugin(app: FastifyInstance) {
  await app.register(rateLimit, { global: false });
});

/**
 * Second half of the `auth` policy: 10/hour keyed by lower(email) from the request body.
 * Composed alongside `config: { rateLimit: RATE_LIMIT_POLICIES.authIp }` on register/login.
 */
export function authEmailRateLimit(app: FastifyInstance): preHandlerAsyncHookHandler {
  return app.rateLimit({
    max: 10,
    timeWindow: '1 hour',
    hook: 'preHandler',
    keyGenerator: (req) => {
      const body = req.body as { email?: unknown } | undefined;
      const email = typeof body?.email === 'string' ? body.email.toLowerCase() : req.ip;
      return `email:${email}`;
    },
  });
}
