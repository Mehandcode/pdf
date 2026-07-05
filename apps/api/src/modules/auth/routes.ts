// Auth routes (foundation §5.3 auth). Register creates a billing_accounts row and logs the
// user in within the same transaction (service.ts).
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { LoginRequestSchema, RegisterRequestSchema, UserDTOSchema } from '@pdfsuite/shared';
import { z } from 'zod';
import { ApiError } from '../../plugins/errors';
import { RATE_LIMIT_POLICIES, authEmailRateLimit } from '../../plugins/rateLimit';
import { requireAuth } from '../../middleware/requireAuth';
import { setSessionCookies, clearSessionCookies } from './session';
import { deleteSession, loginUser, registerUser, toUserDTO } from './service';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.post(
    '/api/auth/register',
    {
      schema: { body: RegisterRequestSchema, response: { 201: z.object({ user: UserDTOSchema }) } },
      config: { rateLimit: RATE_LIMIT_POLICIES.authIp },
      preHandler: [authEmailRateLimit(app)],
    },
    async (request, reply) => {
      const { user, session } = await registerUser(app.db, request.body, app.env.SESSION_TTL_DAYS);
      setSessionCookies(reply, session.token, session.csrfToken, {
        isProd: app.env.NODE_ENV === 'production',
        ttlDays: app.env.SESSION_TTL_DAYS,
      });
      reply.status(201).send({ user: toUserDTO(user) });
    },
  );

  server.post(
    '/api/auth/login',
    {
      schema: { body: LoginRequestSchema, response: { 200: z.object({ user: UserDTOSchema }) } },
      config: { rateLimit: RATE_LIMIT_POLICIES.authIp },
      preHandler: [authEmailRateLimit(app)],
    },
    async (request, reply) => {
      const { user, session } = await loginUser(app.db, request.body, app.env.SESSION_TTL_DAYS);
      setSessionCookies(reply, session.token, session.csrfToken, {
        isProd: app.env.NODE_ENV === 'production',
        ttlDays: app.env.SESSION_TTL_DAYS,
      });
      reply.status(200).send({ user: toUserDTO(user) });
    },
  );

  server.post(
    '/api/auth/logout',
    { config: { rateLimit: RATE_LIMIT_POLICIES.general }, preHandler: [requireAuth] },
    async (request, reply) => {
      if (request.session) {
        await deleteSession(app.db, request.session.id);
      }
      clearSessionCookies(reply, app.env.NODE_ENV === 'production');
      reply.status(204).send();
    },
  );

  server.get(
    '/api/auth/me',
    {
      schema: { response: { 200: z.object({ user: UserDTOSchema }) } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      if (!request.user) throw new ApiError('AUTH_REQUIRED', 'Authentication required.');
      reply.status(200).send({ user: toUserDTO(request.user) });
    },
  );
}
