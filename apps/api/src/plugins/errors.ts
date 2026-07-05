// Error envelope mapper (foundation §5.1). Registers a Fastify error handler that converts
// thrown errors into the canonical ApiError envelope, and exports ApiError for services/routes
// to throw with an explicit code/message/details.
import fp from 'fastify-plugin';
import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { ErrorCode } from '@pdfsuite/shared';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION: 400,
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  CSRF: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  LIMIT_EXCEEDED: 403,
  PLAN_REQUIRED: 402,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INVALID_PDF: 400,
  WEBHOOK_SIGNATURE: 400,
  INTERNAL: 500,
};

export class ApiError extends Error {
  code: ErrorCode;
  details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
  }

  get statusCode(): number {
    return STATUS_BY_CODE[this.code];
  }
}

export const errorsPlugin = fp(async function errorsPlugin(app: FastifyInstance) {
  app.setErrorHandler<FastifyError | ApiError | ZodError>((err, request, reply) => {
    if (err instanceof ApiError) {
      reply.status(err.statusCode).send({
        error: { code: err.code, message: err.message, details: err.details },
      });
      return;
    }

    if (err instanceof ZodError) {
      reply.status(400).send({
        error: { code: 'VALIDATION', message: 'Validation failed', details: err.flatten() },
      });
      return;
    }

    // fastify-type-provider-zod attaches validation errors with this shape.
    if (err.code === 'FST_ERR_VALIDATION') {
      reply.status(400).send({
        error: { code: 'VALIDATION', message: err.message, details: (err as { validation?: unknown }).validation },
      });
      return;
    }

    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err.statusCode === 413) {
      reply.status(413).send({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' },
      });
      return;
    }

    if (err.statusCode === 429) {
      reply.status(429).send({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests',
          details: { retryAfter: reply.getHeader('retry-after') },
        },
      });
      return;
    }

    if (err.statusCode && err.statusCode < 500) {
      reply.status(err.statusCode).send({
        error: { code: 'VALIDATION', message: err.message },
      });
      return;
    }

    request.log.error({ err }, 'unhandled error');
    reply.status(500).send({
      error: { code: 'INTERNAL', message: 'Internal server error' },
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({
      error: { code: 'NOT_FOUND', message: 'Not found' },
    });
  });
});
