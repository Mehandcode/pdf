// CSRF defence in depth (foundation §6.3): Origin check + double-submit token, enforced on
// every non-GET route except the Stripe webhook (which authenticates via signature instead).
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { ApiError } from './errors';
import { CSRF_COOKIE, timingSafeStringEqual } from '../modules/auth/session';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const csrfPlugin = fp(async function csrfPlugin(app: FastifyInstance) {
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    if (request.routeOptions.config?.csrfExempt) return;

    const origin = request.headers.origin ?? request.headers.referer;
    if (!origin || !origin.startsWith(app.env.APP_ORIGIN)) {
      throw new ApiError('CSRF', 'Origin mismatch.');
    }

    // No session yet (e.g. register/login) — Origin check alone gates these; there is no
    // session-bound CSRF token to double-submit until a session exists.
    if (!request.session) return;

    const headerToken = request.headers['x-csrf-token'];
    const cookieToken = request.cookies[CSRF_COOKIE];
    if (
      typeof headerToken !== 'string' ||
      !cookieToken ||
      !timingSafeStringEqual(headerToken, request.session.csrfToken) ||
      !timingSafeStringEqual(cookieToken, request.session.csrfToken)
    ) {
      throw new ApiError('CSRF', 'Missing or invalid CSRF token.');
    }
  });
});

/** Route `config` flag to exempt a route from CSRF checks (Stripe webhook only). */
export const CSRF_EXEMPT = { csrfExempt: true } as const;
