// requirePlan('premium') preHandler factory (foundation §6.6): not premium → 402 PLAN_REQUIRED.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PlanId } from '@pdfsuite/shared';
import { ApiError } from '../plugins/errors';
import { resolveEntitlements } from '../modules/entitlements/service';

export function requirePlan(plan: PlanId) {
  return async function requirePlanHandler(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    if (!request.user) {
      throw new ApiError('AUTH_REQUIRED', 'Authentication required.');
    }
    const entitlements = await resolveEntitlements(request.server.db, request.user.id);
    if (entitlements.plan !== plan) {
      throw new ApiError('PLAN_REQUIRED', `This feature requires the ${plan} plan.`);
    }
  };
}
