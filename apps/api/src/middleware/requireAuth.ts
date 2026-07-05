// requireAuth preHandler (foundation §6.6): loads session→user or 401.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '../plugins/errors';

export async function requireAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.user || !request.session) {
    throw new ApiError('AUTH_REQUIRED', 'Authentication required.');
  }
}
