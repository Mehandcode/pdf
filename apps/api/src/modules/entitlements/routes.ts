// Entitlements routes (foundation §5.3 entitlements).
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ConsumeRequestSchema, ConsumeResponseSchema, EntitlementsDTOSchema } from '@pdfsuite/shared';
import { requireAuth } from '../../middleware/requireAuth';
import { RATE_LIMIT_POLICIES } from '../../plugins/rateLimit';
import { consume, resolveEntitlements } from './service';

export async function entitlementsRoutes(app: FastifyInstance): Promise<void> {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.get(
    '/api/entitlements/me',
    {
      schema: { response: { 200: EntitlementsDTOSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const dto = await resolveEntitlements(app.db, request.user!.id);
      reply.status(200).send(dto);
    },
  );

  server.post(
    '/api/entitlements/consume',
    {
      schema: { body: ConsumeRequestSchema, response: { 200: ConsumeResponseSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.consume },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const remaining = await consume(app.db, request.user!.id, request.body.metric);
      reply.status(200).send({ allowed: true, remaining });
    },
  );
}
