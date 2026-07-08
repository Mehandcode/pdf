// Entitlements routes (foundation §5.3 entitlements).
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ConsumeRequestSchema, ConsumeResponseSchema, EntitlementsDTOSchema } from '@pdfsuite/shared';
import { requireAuth } from '../../middleware/requireAuth';
import { ApiError } from '../../plugins/errors';
import { RATE_LIMIT_POLICIES } from '../../plugins/rateLimit';
import { consume, resolveEntitlements } from './service';

// Only compress/ocr are meant to be counted in bulk (e.g. pages OCR'd in one pass); export and
// comparison remain one-consume-per-action so a client can't smuggle a bulk grant through count.
const COUNTABLE_METRICS = new Set(['compress', 'ocr']);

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
      const { metric, count } = request.body;
      if (count > 1 && !COUNTABLE_METRICS.has(metric)) {
        throw new ApiError('VALIDATION', `"count" must be 1 for metric "${metric}".`, { metric, count });
      }
      const remaining = await consume(app.db, request.user!.id, metric, count);
      reply.status(200).send({ allowed: true, remaining });
    },
  );
}
