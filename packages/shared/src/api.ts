// ---- api.ts (foundation §5.1, §5.2, §5.3) ----
import { z } from 'zod';
import { ProjectPayloadSchema, ProjectSummaryDTOSchema, DocumentRefDTOSchema } from './project';

// ---- 5.1 Error envelope (canonical) ----
export const ErrorCodeSchema = z.enum([
  'VALIDATION',
  'AUTH_REQUIRED',
  'FORBIDDEN',
  'CSRF',
  'NOT_FOUND',
  'CONFLICT',
  'LIMIT_EXCEEDED',
  'PLAN_REQUIRED',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'INVALID_PDF',
  'WEBHOOK_SIGNATURE',
  'INTERNAL',
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(), // human-readable, safe to display
    details: z.unknown().optional(), // e.g. zod issues, {limit, current}
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---- 5.2 selected ----
export const UserDTOSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
  createdAt: z.string().datetime(),
});
export type UserDTO = z.infer<typeof UserDTOSchema>;

export const RegisterRequestSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(10).max(200),
  displayName: z.string().min(1).max(120),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const SaveProjectRequestSchema = ProjectPayloadSchema.extend({
  baseUpdatedAt: z.string().datetime(), // optimistic concurrency
});
export type SaveProjectRequest = z.infer<typeof SaveProjectRequestSchema>;

/** Single source of truth for the max `count` a single `consume` request may carry (mirrored by
 * `ConsumeRequestSchema` below). Callers that need to request more than this in one metered
 * action (e.g. an "OCR all pages" run on a >500-page premium project) must chunk into sequential
 * requests of at most this size — see `apps/web/src/features/text/useOcr.ts`. */
export const CONSUME_MAX_COUNT = 500;

export const ConsumeRequestSchema = z.object({
  metric: z.enum(['export', 'comparison', 'compress', 'ocr']),
  count: z.number().int().min(1).max(CONSUME_MAX_COUNT).default(1),
});
export type ConsumeRequest = z.infer<typeof ConsumeRequestSchema>;

export const ConsumeResponseSchema = z.object({
  allowed: z.literal(true),
  remaining: z.number(), // -1 unlimited
});
export type ConsumeResponse = z.infer<typeof ConsumeResponseSchema>;

export const CheckoutResponseSchema = z.object({
  url: z.string().url(),
});
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;

// ---- 5.3 additional request/response shapes named in the endpoint catalogue ----

export const CopyProjectRequestSchema = z.object({
  name: z.string().min(1).max(200),
});
export type CopyProjectRequest = z.infer<typeof CopyProjectRequestSchema>;

export const ProjectListQuerySchema = z.object({
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
});
export type ProjectListQuery = z.infer<typeof ProjectListQuerySchema>;

export const ProjectListResponseSchema = z.object({
  projects: z.array(ProjectSummaryDTOSchema),
  total: z.number().int(),
});
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

export const CreateDocumentResponseSchema = z.object({
  document: DocumentRefDTOSchema,
});
export type CreateDocumentResponse = z.infer<typeof CreateDocumentResponseSchema>;

export const RevisionKindSchema = z.enum(['manual', 'autosave']);
export type RevisionKind = z.infer<typeof RevisionKindSchema>;

export const RevisionSummaryDTOSchema = z.object({
  id: z.number().int(),
  kind: RevisionKindSchema,
  createdAt: z.string().datetime(),
});
export type RevisionSummaryDTO = z.infer<typeof RevisionSummaryDTOSchema>;

export const RevisionListResponseSchema = z.object({
  revisions: z.array(RevisionSummaryDTOSchema),
});
export type RevisionListResponse = z.infer<typeof RevisionListResponseSchema>;

export const LatestAutosaveDTOSchema = z.object({
  revision: z.object({
    id: z.number().int(),
    createdAt: z.string().datetime(),
    payload: ProjectPayloadSchema,
  }),
});
export type LatestAutosaveDTO = z.infer<typeof LatestAutosaveDTOSchema>;

// GET /api/billing/subscription response — see BillingDTOSchema in ./billing.ts
// (kept there since it shares the SubscriptionStatus enum with billing_accounts).

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
