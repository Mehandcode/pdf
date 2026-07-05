// Stripe webhook route (foundation §5.3 webhooks, §6.4). Raw-body + signature verified; exempt
// from CSRF (auth is the signature itself) and from session/auth middleware.
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { stripeWebhookEvents } from '../../db/schema';
import { ApiError } from '../../plugins/errors';
import { handleStripeEvent } from './handlers';

export async function webhooksRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/webhooks/stripe',
    { config: { rawBody: true, csrfExempt: true } },
    async (request, reply) => {
      const signature = request.headers['stripe-signature'];
      const rawBody = request.rawBody;
      if (!rawBody || typeof signature !== 'string') {
        throw new ApiError('WEBHOOK_SIGNATURE', 'Missing signature or body.');
      }

      let event;
      try {
        event = app.stripe.webhooks.constructEvent(rawBody, signature, app.env.STRIPE_WEBHOOK_SECRET);
      } catch {
        throw new ApiError('WEBHOOK_SIGNATURE', 'Invalid webhook signature.');
      }

      // Idempotency ledger insert (§6.4): zero rows inserted ⇒ duplicate ⇒ 200 immediately.
      const inserted = await app.db
        .insert(stripeWebhookEvents)
        .values({ id: event.id, type: event.type, payload: event as unknown as Record<string, unknown> })
        .onConflictDoNothing({ target: stripeWebhookEvents.id })
        .returning({ id: stripeWebhookEvents.id });

      if (inserted.length === 0) {
        reply.status(200).send({ received: true });
        return;
      }

      try {
        const result = await handleStripeEvent(app.db, event);
        await app.db
          .update(stripeWebhookEvents)
          .set({ status: result, processedAt: new Date() })
          .where(sql`${stripeWebhookEvents.id} = ${event.id}`);
        reply.status(200).send({ received: true });
      } catch (err) {
        await app.db
          .update(stripeWebhookEvents)
          .set({
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
            processedAt: new Date(),
          })
          .where(sql`${stripeWebhookEvents.id} = ${event.id}`);
        request.log.error({ err }, 'stripe webhook handler failed');
        reply.status(500).send({ error: { code: 'INTERNAL', message: 'Webhook handler failed.' } });
      }
    },
  );
}
