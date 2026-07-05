// buildApp(deps: {db, stripe, env}) → Fastify instance (DI for tests, foundation §3).
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rawBody from 'fastify-raw-body';
import { sql } from 'drizzle-orm';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { HealthResponseSchema } from '@pdfsuite/shared';
import { PLAN_LIMITS } from '@pdfsuite/shared';
import type { Db } from './db/client';
import type { Env } from './env';
import type { StripeClient } from './modules/billing/stripeClient';
import { errorsPlugin } from './plugins/errors';
import { authPlugin } from './plugins/auth';
import { csrfPlugin } from './plugins/csrf';
import { rateLimitPlugin } from './plugins/rateLimit';
import { authRoutes } from './modules/auth/routes';
import { projectsRoutes } from './modules/projects/routes';
import { billingRoutes } from './modules/billing/routes';
import { webhooksRoutes } from './modules/webhooks/routes';
import { entitlementsRoutes } from './modules/entitlements/routes';

import './types';

export interface BuildAppDeps {
  db: Db;
  stripe: StripeClient;
  env: Env;
}

// Hard technical ceiling for multipart file uploads: the larger of the two plans' PDF size
// limit, plus a 1 MB envelope for form overhead (§5.4). Plan-specific limits are re-checked
// in the service layer once the actual plan is known.
const MULTIPART_FILE_SIZE_CEILING = PLAN_LIMITS.premium.maxPdfBytes + 1_000_000;
// JSON body ceiling: the larger plan's save-payload cap, plus headroom (§5.4: "JSON routes 5 MB").
const JSON_BODY_LIMIT = PLAN_LIMITS.premium.maxSavePayloadBytes + 1_000_000;

export async function buildApp(deps: BuildAppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: deps.env.LOG_LEVEL },
    bodyLimit: JSON_BODY_LIMIT,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.decorate('db', deps.db);
  app.decorate('stripe', deps.stripe);
  app.decorate('env', deps.env);

  await app.register(errorsPlugin);
  await app.register(cookie);
  await app.register(rawBody, { global: false });
  await app.register(multipart, {
    limits: { fileSize: MULTIPART_FILE_SIZE_CEILING, files: 1 },
  });
  await app.register(rateLimitPlugin);
  await app.register(authPlugin);
  await app.register(csrfPlugin);

  await app.register(authRoutes);
  await app.register(projectsRoutes);
  await app.register(billingRoutes);
  await app.register(webhooksRoutes);
  await app.register(entitlementsRoutes);

  app.get(
    '/api/health',
    { schema: { response: { 200: HealthResponseSchema } } },
    async (_request, reply) => {
      await deps.db.execute(sql`select 1`);
      reply.status(200).send({ ok: true, version: process.env.npm_package_version ?? '0.1.0' });
    },
  );

  return app;
}
