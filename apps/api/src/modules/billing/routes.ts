// Billing routes (foundation §5.3 billing).
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { BillingDTOSchema, CheckoutResponseSchema } from '@pdfsuite/shared';
import { requireAuth } from '../../middleware/requireAuth';
import { RATE_LIMIT_POLICIES } from '../../plugins/rateLimit';
import { createCheckoutSession, createPortalSession, getSubscription } from './service';

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.post(
    '/api/billing/checkout',
    {
      schema: { response: { 200: CheckoutResponseSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.billing },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const result = await createCheckoutSession(app.db, app.stripe, app.env, request.user!);
      reply.status(200).send(result);
    },
  );

  server.post(
    '/api/billing/portal',
    {
      schema: { response: { 200: CheckoutResponseSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.billing },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const result = await createPortalSession(app.db, app.stripe, app.env, request.user!);
      reply.status(200).send(result);
    },
  );

  server.get(
    '/api/billing/subscription',
    {
      schema: { response: { 200: BillingDTOSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const dto = await getSubscription(app.db, request.user!.id);
      reply.status(200).send(dto);
    },
  );
}
