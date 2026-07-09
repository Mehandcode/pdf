// Typed fetch wrapper (foundation §5, §6.3). Every request goes to same-origin `/api/...`
// (Vite dev proxy forwards to the API in dev; same origin in prod once served together or
// reverse-proxied), sends cookies, attaches the CSRF header on non-GET requests, and parses
// JSON responses against the shared Zod schemas. Errors are surfaced as a typed `ApiError`
// carrying the canonical envelope (code/message/details) so UI can branch on `code`.
import { z } from 'zod';
import {
  ApiErrorSchema,
  type ErrorCode,
  type UserDTO,
  UserDTOSchema,
  type RegisterRequest,
  type LoginRequest,
  type ProjectDTO,
  ProjectDTOSchema,
  type ProjectListResponse,
  ProjectListResponseSchema,
  type ProjectPayload,
  type EntitlementsDTO,
  EntitlementsDTOSchema,
  type CheckoutResponse,
  CheckoutResponseSchema,
  type BillingDTO,
  BillingDTOSchema,
  type SaveProjectRequest,
  type CreateAssetResponse,
  CreateAssetResponseSchema,
  type CreateDocumentResponse,
  CreateDocumentResponseSchema,
  type LatestAutosaveDTO,
  LatestAutosaveDTOSchema,
  type ConsumeRequest,
  type ConsumeResponse,
  ConsumeResponseSchema,
} from '@pdfsuite/shared';

const API_BASE = '/api';

/** Thrown for every non-2xx response. Carries the canonical error envelope fields directly. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly status: number;

  constructor(code: ErrorCode, message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** Reads the non-HttpOnly `csrf` cookie set by the server on session creation (§6.3). */
export function readCsrfCookie(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const match = document.cookie.match(/(?:^|;\s*)csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : undefined;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  /** Pass a FormData body as-is (multipart uploads) instead of JSON-encoding it. */
  formData?: FormData;
  query?: Record<string, string | number | undefined>;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = `${API_BASE}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

/** Low-level request: performs the fetch, attaches CSRF, parses errors and (optionally) the
 * success body against a Zod schema. `responseSchema` omitted => caller expects an empty body
 * (204) and gets `undefined`. */
async function request<T>(
  path: string,
  options: RequestOptions,
  // `Input = any` sidesteps a structural-inference pitfall: schemas with `.default()` fields
  // (e.g. ProjectPayloadSchema.settings) have an Input type narrower than Output, and
  // `z.ZodType<T>` (which defaults Input to T) would otherwise make TS infer T from the wrong
  // (input-shaped) side. We only ever care about the Output (parsed) type here.
  responseSchema?: z.ZodType<T, z.ZodTypeDef, any>,
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;

  if (options.formData) {
    body = options.formData;
    // Do not set Content-Type: the browser sets the multipart boundary itself.
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  if (method !== 'GET') {
    const csrf = readCsrfCookie();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  const res = await fetch(buildUrl(path, options.query), {
    method,
    headers,
    body,
    credentials: 'include',
  });

  if (!res.ok) {
    let parsed: z.infer<typeof ApiErrorSchema> | undefined;
    try {
      const json: unknown = await res.json();
      parsed = ApiErrorSchema.parse(json);
    } catch {
      // Response body wasn't a valid envelope (e.g. proxy/network error page).
    }
    if (parsed) {
      throw new ApiError(parsed.error.code, parsed.error.message, res.status, parsed.error.details);
    }
    throw new ApiError('INTERNAL', `Request failed with status ${res.status}`, res.status);
  }

  if (res.status === 204 || !responseSchema) {
    return undefined as T;
  }

  const json: unknown = await res.json();
  return responseSchema.parse(json);
}

/** Like `request`, but for endpoints that return raw bytes (document content) rather than JSON. */
async function requestBinary(path: string): Promise<ArrayBuffer> {
  const res = await fetch(buildUrl(path), { method: 'GET', credentials: 'include' });
  if (!res.ok) {
    let parsed: z.infer<typeof ApiErrorSchema> | undefined;
    try {
      const json: unknown = await res.json();
      parsed = ApiErrorSchema.parse(json);
    } catch {
      // not a JSON error envelope
    }
    if (parsed) {
      throw new ApiError(parsed.error.code, parsed.error.message, res.status, parsed.error.details);
    }
    throw new ApiError('INTERNAL', `Request failed with status ${res.status}`, res.status);
  }
  return res.arrayBuffer();
}

// ---------------------------------------------------------------------------
// Endpoint groups (foundation §5.3) — only the groups this phase's UI needs.
// ---------------------------------------------------------------------------

export const authApi = {
  register(data: RegisterRequest): Promise<{ user: UserDTO }> {
    return request('/auth/register', { method: 'POST', body: data }, z.object({ user: UserDTOSchema }));
  },
  login(data: LoginRequest): Promise<{ user: UserDTO }> {
    return request('/auth/login', { method: 'POST', body: data }, z.object({ user: UserDTOSchema }));
  },
  logout(): Promise<void> {
    return request('/auth/logout', { method: 'POST' });
  },
  me(): Promise<{ user: UserDTO }> {
    return request('/auth/me', { method: 'GET' }, z.object({ user: UserDTOSchema }));
  },
};

export const projectsApi = {
  list(params: { limit?: number; offset?: number } = {}): Promise<ProjectListResponse> {
    return request('/projects', { method: 'GET', query: params }, ProjectListResponseSchema);
  },
  /** Multipart create: `payload` field must precede `document` (apps/api reads fields in
   * streaming order — see apps/api/src/modules/projects/routes.ts). */
  create(file: File, payload: ProjectPayload): Promise<ProjectDTO> {
    const form = new FormData();
    form.set('payload', JSON.stringify(payload));
    form.set('document', file, file.name);
    return request('/projects', { method: 'POST', formData: form }, ProjectDTOSchema);
  },
  get(id: string): Promise<ProjectDTO> {
    return request(`/projects/${id}`, { method: 'GET' }, ProjectDTOSchema);
  },
  copy(id: string, name: string): Promise<ProjectDTO> {
    return request(`/projects/${id}/copy`, { method: 'POST', body: { name } }, ProjectDTOSchema);
  },
  remove(id: string): Promise<void> {
    return request(`/projects/${id}`, { method: 'DELETE' });
  },
  /** PUT save. Throws `ApiError('CONFLICT', …)` (409) when `baseUpdatedAt` is stale (§12.3). */
  save(id: string, body: SaveProjectRequest): Promise<ProjectDTO> {
    return request(`/projects/${id}`, { method: 'PUT', body }, ProjectDTOSchema);
  },
  /** Fetches the raw PDF bytes of one of the project's documents (primary or merged). */
  getDocumentContent(id: string, docId: string): Promise<ArrayBuffer> {
    return requestBinary(`/projects/${id}/documents/${docId}/content`);
  },
  /** Uploads an additional (merged) source document. Premium plan-limits are re-checked server-side. */
  addDocument(id: string, file: File): Promise<CreateDocumentResponse> {
    const form = new FormData();
    form.set('document', file, file.name);
    return request(`/projects/${id}/documents`, { method: 'POST', formData: form }, CreateDocumentResponseSchema);
  },
  /** Uploads an inserted-image asset (WS2). Server validates PNG/JPEG + caps size/count. */
  uploadAsset(id: string, file: File): Promise<CreateAssetResponse> {
    const form = new FormData();
    form.set('asset', file, file.name);
    return request(`/projects/${id}/assets`, { method: 'POST', formData: form }, CreateAssetResponseSchema);
  },
  /** Absolute URL for an inserted-image asset's bytes (for <img>/canvas rendering). */
  assetContentUrl(id: string, assetId: string): string {
    return buildUrl(`/projects/${id}/assets/${assetId}/content`);
  },
  /** Fetches an inserted-image asset's raw bytes (for export embedding). */
  getAssetContent(id: string, assetId: string): Promise<ArrayBuffer> {
    return requestBinary(`/projects/${id}/assets/${assetId}/content`);
  },
  /** Premium-only recovery snapshot (204 = none stored). Does not touch the `projects` row. */
  autosave(id: string, payload: ProjectPayload): Promise<void> {
    return request(`/projects/${id}/autosave`, { method: 'POST', body: payload });
  },
  /** Recovery probe on open (§12.4). Returns `null` on 204 (no autosave revision exists). */
  async latestAutosave(id: string): Promise<LatestAutosaveDTO | null> {
    const res = await fetch(buildUrl(`/projects/${id}/revisions/latest-autosave`), {
      method: 'GET',
      credentials: 'include',
    });
    if (res.status === 204) return null;
    if (!res.ok) {
      let parsed: z.infer<typeof ApiErrorSchema> | undefined;
      try {
        const json: unknown = await res.json();
        parsed = ApiErrorSchema.parse(json);
      } catch {
        // not a JSON error envelope
      }
      if (parsed) throw new ApiError(parsed.error.code, parsed.error.message, res.status, parsed.error.details);
      throw new ApiError('INTERNAL', `Request failed with status ${res.status}`, res.status);
    }
    const json: unknown = await res.json();
    return LatestAutosaveDTOSchema.parse(json);
  },
};

export const entitlementsApi = {
  me(): Promise<EntitlementsDTO> {
    return request('/entitlements/me', { method: 'GET' }, EntitlementsDTOSchema);
  },
  /** Grant-before-engine metering (02-export-compare.md §4.2/§6.4). Throws `ApiError('LIMIT_EXCEEDED', …)`
   * (403) with `details: {limit, used, resetsAt}` when the plan cap is hit. `count` bulk-consumes
   * (currently only 'compress' and 'ocr' allow >1 — see `apps/api/.../entitlements/routes.ts`'s
   * COUNTABLE_METRICS; the server rejects count>1 for other metrics). */
  consume(metric: ConsumeRequest['metric'], count = 1): Promise<ConsumeResponse> {
    return request('/entitlements/consume', { method: 'POST', body: { metric, count } }, ConsumeResponseSchema);
  },
};

export const billingApi = {
  checkout(): Promise<CheckoutResponse> {
    return request('/billing/checkout', { method: 'POST' }, CheckoutResponseSchema);
  },
  portal(): Promise<CheckoutResponse> {
    return request('/billing/portal', { method: 'POST' }, CheckoutResponseSchema);
  },
  subscription(): Promise<BillingDTO> {
    return request('/billing/subscription', { method: 'GET' }, BillingDTOSchema);
  },
};
