# 00 — Foundation Architecture: "PDFSuite" SaaS PDF Tool

Status: **CANONICAL**. This document is the single source of truth for the data model, API
contracts, security model, entitlements, and staged build plan. Downstream architecture specs
(frontend/PDF-engine spec, billing/ops spec) and the implementation MUST conform to the names,
shapes, and conventions pinned here. Deviations require an explicit amendment to this file.

---

## 1. Product Overview & Core Principles

A production-ready SaaS PDF tool: **annotate**, **organise/extract/export**, and **compare** PDFs,
with Free and Premium plans billed via Stripe.

### 1.1 Core principles

| # | Principle | Consequence |
|---|-----------|-------------|
| P1 | **Client-first processing.** PDF rendering, annotation, page re-organisation, diffing, and export all run in the browser (pdf.js, pdf-lib, jsdiff, docx). | The server never renders, parses beyond page-count validation, or transforms PDFs. No PDF processing queue, no worker fleet. |
| P2 | **Server persists project data only on Save / autosave** by a signed-in user. | Anonymous users can use the tool fully in-memory; nothing leaves the browser until Save. |
| P3 | **The client is untrusted.** Any premium flag, limit counter, or plan value held client-side is advisory UI state only. | Every limit and premium gate is re-checked server-side on the API call that matters (save, upload, consume, checkout). |
| P4 | **Entitlements are derived server-side from the database billing record**, which is written only by verified, idempotent Stripe webhooks (plus the initial free default). | No API endpoint lets a client set its own plan. |
| P5 | **Annotations are vector data in PDF point space** and are never rasterised before export. | One canonical annotation schema shared by client, server, and export code. |
| P6 | **Everything is TypeScript**; contracts live in one shared package as Zod schemas from which both request validation (API) and static types (web) derive. | No hand-duplicated DTOs. |

### 1.2 Trusted vs untrusted (summary — detail in §6.7)

- **Trusted:** the API process, the Postgres database, Stripe webhook payloads *after* signature
  verification, environment secrets.
- **Untrusted:** everything from the browser — request bodies, uploaded PDFs, claimed plan/limits,
  annotation payloads (validated against schema and plan-allowed tools), file sizes/page counts
  (re-measured server-side), CSRF-relevant headers until checked.
- **Honest boundary:** because export/compare execute client-side, a user who tampers with the
  client can run them locally without a server grant. The server-side enforcement point is the
  *metered grant* (`POST /api/entitlements/consume`) plus every persistence path. Tampering yields
  no persisted data, no plan change, and no access to other users' data. This is accepted and
  documented (see §10 Risks, R1).

---

## 2. Tech Stack & Rationale

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Language | TypeScript 5.x everywhere, `"strict": true` | Pinned requirement. Single language across web/api/shared/pdf-engine. |
| Package manager / monorepo | **pnpm workspaces** (pnpm ≥ 9) | Strict, non-flat `node_modules` catches phantom dependencies (important with 4 packages); `workspace:*` protocol; content-addressed store is fast in CI; better peer-dep handling than npm workspaces. |
| Frontend | React 18 + Vite 5 SPA (`apps/web`) | Pinned requirement. |
| Backend | **Node 24 (current LTS) + Fastify 5** (`apps/api`) | Fastify over Express: first-class TypeScript types, schema-attached routes, built-in structured logging (pino), plugin encapsulation, `@fastify/rate-limit`, `@fastify/cookie`, `fastify-raw-body` for Stripe webhook raw-body access, and `app.inject()` for HTTP tests without opening a port (critical for the no-Docker CI). |
| Database | PostgreSQL 16 (prod), **PGlite** (`@electric-sql/pglite`) in tests | Pinned. All SQL is standard Postgres; no extensions beyond built-ins (`gen_random_uuid()` is core since PG13; we deliberately avoid `citext` etc. for PGlite parity — case-insensitive email via unique index on `lower(email)`). |
| ORM | **Drizzle ORM + drizzle-kit** | Drizzle over Prisma: (a) official `drizzle-orm/pglite` driver — the same schema, query builder, and migrator run against real Postgres (`drizzle-orm/node-postgres` + `pg`) and PGlite with only the driver swapped; (b) migrations are plain `.sql` files (auditable, standard Postgres); (c) no query-engine binary or codegen step to break CI; (d) SQL-shaped API keeps the schema the source of truth. Prisma's PGlite path needs a driver-adapter preview and ships a Rust engine — more moving parts for zero gain here. |
| Auth | **Hand-rolled DB-backed sessions** (pattern from the Lucia guide) + `argon2` (argon2id) | Lucia-the-library is deprecated (its author converted it into a guide); the pattern is small and auditable: 32-byte random token, SHA-256 hash stored in a `sessions` table, HttpOnly cookie. `argon2` npm ships prebuilt binaries (no node-gyp in CI). Details §6. |
| Validation | **Zod 3** in `packages/shared` | One schema → runtime validation (API via `fastify-type-provider-zod`) + inferred TS types (web). |
| Payments | Stripe (`stripe` npm SDK) — Checkout, Billing Portal, webhooks | Pinned. Mocked in tests; `stripe.webhooks.generateTestHeaderString()` produces validly signed fixture headers without the Stripe CLI. |
| PDF render/text | **pdfjs-dist** (pdf.js) | Rendering canvas + text layer + text extraction (Stage 6 diff). Worker bundled locally via Vite (`?url` import) — no CDN. |
| PDF write/export | **pdf-lib** | Pure-TS, browser-native PDF authoring: draw vector annotations, create real Link annotations, reorder/rotate/copy pages across documents, save flattened output. Coordinate system is PDF point space, origin bottom-left — matches our stored coordinates 1:1. |
| Diff | **`diff` (jsdiff)** | Actively maintained (diff-match-patch is archived); `diffWordsWithSpace` gives the required word-level diff; small. |
| DOCX | **`docx`** npm package | Pure-TS in-browser DOCX authoring; streams to Blob for download. |
| Pen smoothing | **perfect-freehand** (recommendation; frontend spec may confirm) | Battle-tested stroke smoothing; output resampled to our point-list shape. |
| API tests | Vitest + `app.inject()` + PGlite | No port, no DB server, parallel-safe (one PGlite per test file). |
| E2E | Playwright | Drives Vite build + API (PGlite + in-process Stripe fake). Chromium only in CI. |

---

## 3. Repository Structure

Monorepo root: `/home/dominic/projects/pdf` (package name `pdfsuite`). pnpm workspaces.

```
pdf/
├── package.json                  # root: scripts fan-out (build/test/lint/typecheck), devDeps: typescript, vitest, eslint, prettier
├── pnpm-workspace.yaml           # packages: ["apps/*", "packages/*"]
├── tsconfig.base.json            # strict, ES2022, moduleResolution bundler; path aliases @pdfsuite/*
├── .env.example                  # §6.9
├── .github/workflows/ci.yml     # §9.4
├── docs/architecture/            # this doc + 01-frontend-pdf-engine.md + 02-export-compare.md (billing/ops covered in §5–§6; future 03-billing-ops.md optional)
│
├── apps/
│   ├── api/                      # Fastify API server  (package: @pdfsuite/api)
│   │   ├── package.json
│   │   ├── drizzle.config.ts     # drizzle-kit config → src/db/migrations
│   │   └── src/
│   │       ├── index.ts          # entrypoint: loadEnv → createDb → buildApp → listen
│   │       ├── app.ts            # buildApp(deps: {db, stripe, env}) → Fastify instance (DI for tests)
│   │       ├── env.ts            # zod-validated process.env → Env object; fails fast
│   │       ├── db/
│   │       │   ├── schema.ts     # Drizzle table definitions (single file; source of truth mirrors §4)
│   │       │   ├── client.ts     # createDb(env): node-postgres driver (prod) | pglite driver (env.DATABASE_URL === "pglite://memory")
│   │       │   ├── migrate.ts    # runMigrations(db) — used at startup and in test setup
│   │       │   └── migrations/   # generated .sql files, committed
│   │       ├── plugins/
│   │       │   ├── auth.ts       # session lookup decorator: request.user, request.session
│   │       │   ├── csrf.ts       # Origin check + double-submit header verification (§6.3)
│   │       │   ├── rateLimit.ts  # @fastify/rate-limit policies (§6.5)
│   │       │   └── errors.ts     # error envelope mapper (§5.1)
│   │       ├── middleware/
│   │       │   ├── requireAuth.ts
│   │       │   └── requirePlan.ts        # entitlement middleware (§6.6)
│   │       ├── modules/
│   │       │   ├── auth/    { routes.ts, service.ts, password.ts, session.ts }
│   │       │   ├── projects/{ routes.ts, service.ts, limits.ts }
│   │       │   ├── billing/ { routes.ts, service.ts, stripeClient.ts, stripeFake.ts }
│   │       │   ├── webhooks/{ routes.ts, handlers.ts }         # raw-body route, idempotent handlers (§6.4)
│   │       │   └── entitlements/{ routes.ts, service.ts }      # resolveEntitlements(), consume()
│   │       └── test/
│   │           ├── helpers.ts    # makeTestApp(): PGlite + migrations + stripe mock + inject helpers
│   │           └── fixtures/stripe/   # webhook event JSON fixtures (§9.2)
│   │
│   └── web/                      # React 18 + Vite SPA  (package: @pdfsuite/web)
│       ├── package.json
│       ├── vite.config.ts        # dev proxy /api → localhost:3000; pdf.js worker asset handling
│       └── src/
│           ├── main.tsx, App.tsx, routes.tsx
│           ├── api/client.ts     # typed fetch wrapper: credentials:'include', X-CSRF-Token header, zod-parsed responses
│           ├── stores/           # zustand: session, project, viewer, annotations, organizer, compare
│           ├── features/
│           │   ├── auth/         # login/register forms, session bootstrap
│           │   ├── dashboard/    # project list, plan badge, usage meters
│           │   ├── billing/      # pricing page, checkout/portal buttons, subscription status
│           │   ├── viewer/       # Stage 2: VirtualizedPageList, PageCanvas, TextLayer, AnnotationLayer, ZoomControls, NavBar
│           │   ├── annotate/     # Stage 3: toolbars, sidebar, tool controllers
│           │   ├── organizer/    # Stage 4: ThumbnailGrid, drag-drop, page ops UI
│           │   ├── export/       # Stage 5: export dialog, print, share
│           │   └── compare/      # Stage 6: compare setup + result views
│           └── styles/
│
└── packages/
    ├── shared/                   # (package: @pdfsuite/shared) — NO runtime deps except zod
    │   └── src/
    │       ├── index.ts
    │       ├── annotations.ts    # AnnotationSchema, PointsOrBounds, ToolId (§5.2 — canonical)
    │       ├── project.ts        # PageRef, ProjectPayload, ProjectDTO, revision types
    │       ├── api.ts            # every request/response schema in §5, error envelope + ErrorCode
    │       ├── entitlements.ts   # PlanId, PLAN_LIMITS table (§7 — canonical), tool→plan map, EntitlementsDTO
    │       └── billing.ts        # SubscriptionStatus, BillingDTO
    │
    └── pdf-engine/               # (package: @pdfsuite/pdf-engine) — framework-agnostic, browser-target, NO React
        └── src/
            ├── index.ts
            ├── coords.ts         # viewport↔PDF-point transforms (§5.2.1) — pure functions, unit-tested
            ├── docSource.ts      # loaded-document registry (primary + merged sources)
            ├── pageSequence.ts   # PageRef ops: move/multi-move/rotate/duplicate/delete/insert + annotation.page remapping (§4.6)
            ├── annotationOps.ts  # add/edit/select/hit-test; per-page undo/redo command stacks; clearPage
            ├── eraser.ts         # partial vector eraser: stroke segmentation/splitting geometry
            ├── smoothing.ts      # pen smoothing (perfect-freehand adapter) → point list
            ├── history.ts        # NavigationHistory<T>: generic back/forward stack (viewer pages + compare hunks; Stage 2 & 6)
            ├── pageRange.ts      # "1-5,8" page-range parser w/ typed errors (Stage 6 compare) — added via §11 amendment
            ├── exportPdf.ts      # pdf-lib: rebuild doc per PageRef order + draw vector annotations + Link/URI annots (§ Stage 5)
            ├── exportDocx.ts     # pdf.js text extraction → docx builder
            ├── textDiff.ts       # Stage 6 primary: extract words w/ positions → jsdiff word diff → DiffResult
            └── rasterCompare.ts  # Stage 6 secondary: same-scale render → pixel delta mask
```

Responsibilities:

- **`packages/shared`** — the contract package. Zod schemas + inferred types + the entitlement
  constants. Imported by `apps/api` (validation + enforcement) and `apps/web`/`pdf-engine`
  (types + advisory UI checks). Anything here is canonical for downstream specs.
- **`packages/pdf-engine`** — all client PDF logic that is not React. Everything unit-testable in
  Node (coords, pageSequence, eraser geometry, history, diff) lives here so Vitest covers it
  without a browser.
- **`apps/api`** — HTTP, auth, persistence, billing, entitlement enforcement. Never imports
  pdf-engine (server does not process PDFs) except one narrow utility: server-side page-count/size
  validation of uploads uses `pdf-lib`'s `PDFDocument.load(bytes).getPageCount()` implemented
  directly in `modules/projects/limits.ts` (not via pdf-engine).
- **`apps/web`** — React shell, routing, stores, feature UI; delegates PDF work to pdf-engine and
  contracts to shared.

Root scripts: `pnpm build`, `pnpm test` (Vitest workspace — no DB server needed), `pnpm test:e2e`
(Playwright), `pnpm lint`, `pnpm typecheck`, `pnpm db:generate` (drizzle-kit), `pnpm db:migrate`.

---

## 4. Data Model — PostgreSQL Schema

### 4.1 Conventions

- IDs: `uuid DEFAULT gen_random_uuid()` for user-visible entities; `bigint GENERATED ALWAYS AS IDENTITY` for internal append-only rows.
- Timestamps: `timestamptz`, UTC, `DEFAULT now()`.
- All JSONB payloads are validated by the Zod schemas in `@pdfsuite/shared` before write; the DB adds cheap `CHECK`s only where structural (e.g. enum-like text columns).
- Drizzle schema in `apps/api/src/db/schema.ts` mirrors this SQL exactly; the SQL below is normative.

### 4.2 Full DDL

```sql
-- ============ users ============
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,                -- argon2id encoded string
  display_name  text NOT NULL,                -- used as annotation author attribution default
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));  -- case-insensitive uniqueness, no citext (PGlite parity)

-- ============ sessions ============
CREATE TABLE sessions (
  id            text PRIMARY KEY,             -- sha256 hex of the 32-byte random token; raw token only in cookie
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token    text NOT NULL,                -- random, mirrored in non-HttpOnly cookie (double submit, §6.3)
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  ip            text,
  user_agent    text
);
CREATE INDEX sessions_user_id_idx    ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);   -- sweeper deletes expired rows

-- ============ billing_accounts ============ (1:1 with users; row created at registration with plan='free')
CREATE TABLE billing_accounts (
  user_id                uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  stripe_customer_id     text UNIQUE,
  stripe_subscription_id text UNIQUE,
  plan                   text NOT NULL DEFAULT 'free'
                           CHECK (plan IN ('free','premium')),
  status                 text NOT NULL DEFAULT 'none'
                           CHECK (status IN ('none','active','trialing','past_due','canceled','incomplete','unpaid')),
  current_period_end     timestamptz,
  cancel_at_period_end   boolean NOT NULL DEFAULT false,
  last_stripe_event_at   timestamptz,          -- Stripe event.created of last applied event; guards out-of-order webhooks
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_accounts_customer_idx ON billing_accounts (stripe_customer_id);

-- ============ documents ============  (immutable uploaded PDF bytes)
CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename    text NOT NULL,
  content     bytea NOT NULL,                 -- the PDF itself; §4.4 justification
  sha256      text NOT NULL,                  -- hex; integrity + per-owner dedupe
  size_bytes  integer NOT NULL CHECK (size_bytes > 0),
  page_count  integer NOT NULL CHECK (page_count > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, sha256)                   -- re-upload of identical file reuses the row
);
CREATE INDEX documents_owner_idx ON documents (owner_id);

-- ============ projects ============  (current saved state; client-authoritative payload)
CREATE TABLE projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  pages           jsonb NOT NULL DEFAULT '[]',   -- PageRef[]  (§4.5) — ordering, rotation, source mapping
  annotations     jsonb NOT NULL DEFAULT '[]',   -- Annotation[] (§5.2) — full replacement on Save
  settings        jsonb NOT NULL DEFAULT '{}',   -- viewer settings: zoom mode, last page, sidebar state…
  doc_metadata    jsonb NOT NULL DEFAULT '{}',   -- title/author/subject/keywords to write on export
  schema_version  integer NOT NULL DEFAULT 1,    -- payload shape version for forward migration
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()   -- optimistic-concurrency token (§5.4 PUT)
);
CREATE INDEX projects_owner_updated_idx ON projects (owner_id, updated_at DESC);

-- ============ project_documents ============  (which uploaded documents a project references: primary + merged)
CREATE TABLE project_documents (
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  role        text NOT NULL CHECK (role IN ('primary','merged')),
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, document_id)
);
CREATE INDEX project_documents_doc_idx ON project_documents (document_id);
-- Exactly one 'primary' per project — enforced in service layer + partial unique index:
CREATE UNIQUE INDEX project_documents_one_primary_uq
  ON project_documents (project_id) WHERE role = 'primary';

-- ============ project_revisions ============  (Save history + autosave/recovery)
CREATE TABLE project_revisions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('manual','autosave')),
  payload      jsonb NOT NULL,               -- full snapshot: {name, pages, annotations, settings, docMetadata, schemaVersion}
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_revisions_lookup_idx ON project_revisions (project_id, kind, created_at DESC);
-- Retention (service layer, same transaction as insert): keep newest 10 'manual' and 3 'autosave' per project.

-- ============ stripe_webhook_events ============  (idempotency ledger, §6.4)
CREATE TABLE stripe_webhook_events (
  id           text PRIMARY KEY,              -- Stripe event id ("evt_…") — natural idempotency key
  type         text NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'received'
                 CHECK (status IN ('received','processed','skipped','failed')),
  error        text,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX stripe_webhook_events_type_idx ON stripe_webhook_events (type, received_at DESC);

-- ============ usage_counters ============  (metered free-plan actions; monthly windows, UTC)
CREATE TABLE usage_counters (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metric       text NOT NULL CHECK (metric IN ('export','comparison')),
  period_start date NOT NULL,                 -- first day of UTC month
  count        integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (user_id, metric, period_start)
);
-- Increment pattern (atomic, race-safe):
--   INSERT ... VALUES ($uid,$metric,$period,1)
--   ON CONFLICT (user_id,metric,period_start) DO UPDATE SET count = usage_counters.count + 1
--   WHERE usage_counters.count < $limit  RETURNING count;
-- (no returned row ⇒ limit reached ⇒ 403 LIMIT_EXCEEDED)
```

### 4.3 Why JSONB for `pages` / `annotations` / `settings` (vs. row-per-annotation)

The client is authoritative for the whole editing session (P1/P2): Save transmits the complete
current state and Load returns it wholesale. The server never queries "annotations where color =
red"; it only stores, size-checks, schema-validates, and returns. A row-per-annotation model would
force a chatty diff/merge protocol that contradicts client-first, and buys nothing we need.
Costs accepted: per-Save payload rewrite (fine — capped at 5 MB payload, §7), no server-side
annotation indexing (not required by any stage). Limits that *are* enforced (annotation count,
premium tools present) are computed by validating the array on write. `schema_version` +
Zod-with-defaults handles payload evolution.

### 4.4 Why `bytea` for PDF content (vs. object storage)

The environment has no S3/object store and no Docker; adding one is out of scope for the
foundation. Postgres TOASTs large `bytea` transparently; our hard cap is 100 MB (premium),
acceptable for a v1. `documents` rows are immutable (edits are represented as `pages`/annotation
data, never rewritten bytes), so there is no update-amplification. Streaming to the client uses a
single `SELECT content` with `Content-Type: application/pdf`. **Risk R2** (§10) records the
migration path: swap `content bytea` for `storage_key text` behind the same
`GET …/content` endpoint — no API change.

### 4.5 `pages` column — canonical `PageRef` shape

```ts
// @pdfsuite/shared/src/project.ts
export const PageRefSchema = z.object({
  id: z.string().uuid(),          // stable identity of this page slot, client-generated
  documentId: z.string().uuid(),  // documents.id — primary or merged source
  sourcePageIndex: z.number().int().min(0),  // 0-based page index in the SOURCE document
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]), // clockwise, additive to source
});
export type PageRef = z.infer<typeof PageRefSchema>;
// projects.pages = PageRef[]  — array order IS the document page order.
```

Duplicate = new `PageRef` with new `id`, same `documentId`/`sourcePageIndex`. Delete = remove the
ref. Merge = upload second document (`role='merged'`), insert its PageRefs. Server validates on
Save: every `documentId` ∈ project_documents; every `sourcePageIndex` < that document's
`page_count`; total pages ≤ plan limit.

### 4.6 Annotation ↔ page binding (canonical rule)

`Annotation.page` is the **0-based index into the current `pages` array**. All page-sequence
operations (`packages/pdf-engine/src/pageSequence.ts`) atomically remap `annotation.page` values
in the same operation: move/reorder shifts indices; delete removes that page's annotations;
duplicate deep-copies its annotations with fresh `id`s. The server re-validates on Save that every
`annotation.page < pages.length`. Downstream specs MUST NOT introduce a different binding.

### 4.7 Migration strategy

- `drizzle-kit generate` diffs `schema.ts` → numbered `.sql` files in
  `apps/api/src/db/migrations/`, **committed to git**, reviewed like code.
- Applied by `runMigrations(db)` (drizzle migrator) — called (a) at API startup (guarded by
  `MIGRATE_ON_START=true`, default true in dev/prod single-instance, false when running via
  `pnpm db:migrate` in a deploy step), and (b) in every test setup against a fresh PGlite, so tests
  always exercise the real migration path.
- Rules: forward-only; additive first (new column nullable/defaulted → backfill → constraint);
  destructive changes require a two-release deprecation. JSONB payload shape changes bump
  `projects.schema_version` and are upgraded lazily on read in the service layer.

---

## 5. API Surface

Base path `/api`. JSON unless noted. All responses and bodies are Zod schemas in
`@pdfsuite/shared/src/api.ts`; names below are the canonical exported identifiers.

### 5.1 Error envelope (canonical)

```ts
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum([
      'VALIDATION','AUTH_REQUIRED','FORBIDDEN','CSRF','NOT_FOUND','CONFLICT',
      'LIMIT_EXCEEDED','PLAN_REQUIRED','PAYLOAD_TOO_LARGE','RATE_LIMITED',
      'INVALID_PDF','WEBHOOK_SIGNATURE','INTERNAL',
    ]),
    message: z.string(),                 // human-readable, safe to display
    details: z.unknown().optional(),     // e.g. zod issues, {limit, current}
  }),
});
```

HTTP mapping: `VALIDATION`→400, `AUTH_REQUIRED`→401, `CSRF`/`FORBIDDEN`/`LIMIT_EXCEEDED`→403,
`NOT_FOUND`→404, `CONFLICT`→409, `PAYLOAD_TOO_LARGE`→413, `PLAN_REQUIRED`→402, `RATE_LIMITED`→429,
`WEBHOOK_SIGNATURE`→400, `INTERNAL`→500.

### 5.2 Canonical shared types

```ts
// ---- annotations.ts (CANONICAL — pinned) ----
export const ToolIdSchema = z.enum([
  'pen','highlighter','text-highlight','text-underline','text-strikeout',
  'rect','comment','link','signature','line',
]);
export type ToolId = z.infer<typeof ToolIdSchema>;

const Pt = z.object({ x: z.number(), y: z.number() });            // PDF points
const RectPts = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }); // x,y = LOWER-LEFT corner

export const PointsOrBoundsSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('points'), points: z.array(Pt).min(2) }),   // pen, highlighter, line(2 pts), drawn signature
  z.object({ type: z.literal('bounds'), ...RectPts.shape }),             // rect, comment anchor, link region, uploaded signature placement
  z.object({ type: z.literal('quads'),  rects: z.array(RectPts).min(1) }),// text-highlight/underline/strikeout (one rect per line fragment)
]);

export const AnnotationSchema = z.object({
  id: z.string().uuid(),                 // client-generated uuid v4
  page: z.number().int().min(0),         // index into project pages[] — binding rule §4.6
  author: z.string().min(1).max(120),    // display name at creation time
  timestamp: z.string().datetime(),      // ISO 8601 UTC, creation time (edits update it)
  tool: ToolIdSchema,
  pointsOrBounds: PointsOrBoundsSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  thickness: z.number().min(0).max(72),  // PDF points; 0 where N/A (comment, link, uploaded signature)
  opacity: z.number().min(0).max(1),     // highlighter renders with multiply blend; opacity still ≤1
  content: z.string().max(20_000).nullable(),
  // content semantics by tool: comment → text; link → absolute https URL;
  // signature(uploaded) → PNG data URI (≤200 KB); all others → null.
  fill: z.boolean().optional(),
  // rect ONLY: true = filled with `color` at `opacity` (border drawn iff thickness>0);
  // false/absent = hollow (stroke of `color`/`thickness`). CANONICAL — supersedes the
  // interim `thickness:0 ⇒ filled` encoding in 01-frontend-pdf-engine §16-A1. Ignored for
  // all other tools. See §11 Reconciliation A-RECT.
});
export type Annotation = z.infer<typeof AnnotationSchema>;
```

#### 5.2.1 Coordinate convention (CANONICAL)

- Unit: **PDF points** (1/72 inch). Origin: **bottom-left of the unrotated source page**, y-up —
  identical to the PDF spec and pdf-lib.
- Conversion at the drawing surface only:
  screen→PDF via pdf.js `viewport.convertToPdfPoint(vx, vy)`; PDF→screen via
  `viewport.convertToViewportPoint(px, py)`. Wrapped as pure functions
  `toPdfPoint(viewport, {x,y})` / `toViewportPoint(viewport, {x,y})` in
  `packages/pdf-engine/src/coords.ts` (round-trip unit-tested at zooms 0.5/1/2 and rotations
  0/90/180/270).
- `PageRef.rotation` is *display/export* rotation; stored annotation coordinates remain in the
  unrotated source-page space. Export applies rotation via pdf-lib page rotation; the viewport
  handles it on screen.

```ts
// ---- project.ts ----
export const ProjectPayloadSchema = z.object({     // the client-authoritative saved state
  name: z.string().min(1).max(200),
  pages: z.array(PageRefSchema).min(1),
  annotations: z.array(AnnotationSchema),
  settings: z.record(z.unknown()).default({}),     // viewer prefs; opaque to server
  docMetadata: z.object({
    title: z.string().max(500).optional(),  author: z.string().max(500).optional(),
    subject: z.string().max(500).optional(), keywords: z.string().max(1000).optional(),
  }).default({}),
  schemaVersion: z.literal(1).default(1),
});

export const ProjectDTOSchema = ProjectPayloadSchema.extend({
  id: z.string().uuid(),
  documents: z.array(z.object({                    // for the client to fetch bytes per source
    id: z.string().uuid(), role: z.enum(['primary','merged']),
    filename: z.string(), sizeBytes: z.number(), pageCount: z.number(), sha256: z.string(),
  })),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),                // echo back as baseUpdatedAt on next save
});

export const ProjectSummaryDTOSchema = z.object({
  id: z.string().uuid(), name: z.string(),
  pageCount: z.number(), annotationCount: z.number(),
  updatedAt: z.string().datetime(), createdAt: z.string().datetime(),
});

// ---- api.ts (selected) ----
export const UserDTOSchema = z.object({ id: z.string().uuid(), email: z.string().email(), displayName: z.string(), createdAt: z.string().datetime() });
export const RegisterRequestSchema = z.object({ email: z.string().email().max(320), password: z.string().min(10).max(200), displayName: z.string().min(1).max(120) });
export const LoginRequestSchema = z.object({ email: z.string().email(), password: z.string() });
export const SaveProjectRequestSchema = ProjectPayloadSchema.extend({ baseUpdatedAt: z.string().datetime() }); // optimistic concurrency
export const ConsumeRequestSchema = z.object({ metric: z.enum(['export','comparison']) });
export const CheckoutResponseSchema = z.object({ url: z.string().url() });

// ---- entitlements.ts ----
export const EntitlementsDTOSchema = z.object({
  plan: z.enum(['free','premium']),
  status: z.string(),                              // billing status for display
  currentPeriodEnd: z.string().datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  limits: z.object({
    maxPdfBytes: z.number(), maxPages: z.number(), maxProjects: z.number(),
    exportsPerMonth: z.number(), comparisonsPerMonth: z.number(),   // -1 = unlimited
    maxAnnotationsPerProject: z.number(), maxSavePayloadBytes: z.number(),
    allowedTools: z.array(ToolIdSchema), autosave: z.boolean(),
  }),
  usage: z.object({
    projects: z.number(), exportsThisPeriod: z.number(), comparisonsThisPeriod: z.number(),
  }),
});
```

### 5.3 Endpoint catalogue

Legend — Auth: `public` | `session` (valid session cookie) | `session+csrf` (also passes CSRF
check §6.3; applies to ALL non-GET session routes) | `stripe-sig`. RL = rate-limit policy (§6.5).

#### Auth (`modules/auth`)

| Method & Path | Auth | Request | 2xx Response | Errors | RL |
|---|---|---|---|---|---|
| `POST /api/auth/register` | public | `RegisterRequest` | 201 `{user: UserDTO}` + session cookies set | 400 VALIDATION; 409 CONFLICT (email taken) | `auth` |
| `POST /api/auth/login` | public | `LoginRequest` | 200 `{user: UserDTO}` + session cookies set | 401 AUTH_REQUIRED (bad creds — same message for unknown email vs wrong password) | `auth` |
| `POST /api/auth/logout` | session+csrf | — | 204, cookies cleared, session row deleted | 401 | `general` |
| `GET /api/auth/me` | session | — | 200 `{user: UserDTO}` | 401 | `general` |

Register also inserts `billing_accounts` row (`plan='free'`, `status='none'`) in the same
transaction, and logs the user in (sets cookies).

#### Projects (`modules/projects`)

| Method & Path | Auth | Request | 2xx Response | Errors | RL |
|---|---|---|---|---|---|
| `GET /api/projects` | session | `?limit=1..100&offset` | 200 `{projects: ProjectSummaryDTO[], total: number}` | 401 | `general` |
| `POST /api/projects` | session+csrf | **multipart/form-data**: field `document` = PDF file (required); field `payload` = JSON string matching `ProjectPayloadSchema` | 201 `ProjectDTO` | 400 VALIDATION / INVALID_PDF (not parseable, encrypted); 403 LIMIT_EXCEEDED (project count, size, pages, annotation rules); 413 | `upload` |
| `GET /api/projects/:id` | session (owner) | — | 200 `ProjectDTO` | 401; 404 (not found OR not owner — no existence leak) | `general` |
| `PUT /api/projects/:id` | session+csrf (owner) | `SaveProjectRequest` (JSON — **Save**; no bytes) | 200 `ProjectDTO` (fresh `updatedAt`) | 400; 403 LIMIT_EXCEEDED / FORBIDDEN (premium tool on free plan); 404; 409 CONFLICT (`baseUpdatedAt` ≠ current — client must reload/merge); 413 | `save` |
| `POST /api/projects/:id/copy` | session+csrf (owner) | `{name: string}` | 201 `ProjectDTO` (**Save As** — server-side copy of current state incl. document links; no re-upload) | 403 LIMIT_EXCEEDED (project count); 404 | `general` |
| `POST /api/projects/:id/documents` | session+csrf (owner) | multipart: `document` file, field `role="merged"` | 201 `{document: {id,…}}` (for Stage 4 merge) | 400 INVALID_PDF; 403 LIMIT_EXCEEDED (combined size/pages); 413 | `upload` |
| `GET /api/projects/:id/documents/:docId/content` | session (owner) | — | 200 `application/pdf` bytes (`Cache-Control: private, max-age=3600`, `ETag: sha256`) | 404 | `download` |
| `POST /api/projects/:id/autosave` | session+csrf (owner) | `ProjectPayload` | 204 (writes `project_revisions kind='autosave'`; does NOT touch `projects` row) | 400; 403 (autosave not in plan → PLAN_REQUIRED); 404; 413 | `autosave` |
| `GET /api/projects/:id/revisions` | session (owner) | — | 200 `{revisions: [{id, kind, createdAt}]}` | 404 | `general` |
| `GET /api/projects/:id/revisions/latest-autosave` | session (owner) | — | 200 `{revision: {id, createdAt, payload: ProjectPayload}}` or 204 (none) — recovery probe on open | 404 | `general` |
| `POST /api/projects/:id/revisions/:revId/restore` | session+csrf (owner) | — | 200 `ProjectDTO` (revision payload applied to project, new manual revision recorded) | 404 | `general` |
| `DELETE /api/projects/:id` | session+csrf (owner) | — | 204 (cascade revisions/links; documents GC'd when unreferenced) | 404 | `general` |

`PUT` (Save) vs `POST /copy` (Save As) is the canonical mapping. Save updates annotations, page
order (`pages`), `settings`, `docMetadata`, `name` — the whole `ProjectPayload` — and appends a
`manual` revision in the same transaction.

#### Billing (`modules/billing`)

| Method & Path | Auth | Request | 2xx Response | Errors | RL |
|---|---|---|---|---|---|
| `POST /api/billing/checkout` | session+csrf | — (price from `STRIPE_PRICE_PREMIUM_MONTHLY`) | 200 `CheckoutResponse` `{url}` — Stripe Checkout session; creates/reuses `stripe_customer_id` | 409 CONFLICT (already premium-active) | `billing` |
| `POST /api/billing/portal` | session+csrf | — | 200 `{url}` — Stripe Billing Portal session | 404 NOT_FOUND (no stripe customer yet) | `billing` |
| `GET /api/billing/subscription` | session | — | 200 `{plan, status, currentPeriodEnd, cancelAtPeriodEnd}` (from DB, never live Stripe) | 401 | `general` |

Checkout success/cancel URLs: `${APP_ORIGIN}/billing/success` / `${APP_ORIGIN}/pricing`.
`client_reference_id = user.id`; customer created with `metadata.userId`.

#### Webhooks (`modules/webhooks`)

| Method & Path | Auth | Request | Response | RL |
|---|---|---|---|---|
| `POST /api/webhooks/stripe` | stripe-sig (raw body + `Stripe-Signature`; NO session, NO CSRF, exempt from body-size JSON parsing) | Stripe event | 200 `{received: true}` (also for duplicates/skips); 400 WEBHOOK_SIGNATURE on bad sig; 500 → Stripe retries | none (sig-gated) |

Handled events & effects on `billing_accounts` (all idempotent, §6.4):

| Event | Effect |
|---|---|
| `checkout.session.completed` | resolve user via `client_reference_id`; set `stripe_customer_id`, `stripe_subscription_id`; fetch/derive status → usually `plan='premium', status='active'`, set `current_period_end` |
| `customer.subscription.created` / `updated` | upsert status, `current_period_end`, `cancel_at_period_end`; `plan='premium'` iff status ∈ {active, trialing, past_due*}; (*past_due keeps premium until period end — grace) |
| `customer.subscription.deleted` | `plan='free'`, `status='canceled'`, keep ids for portal history |
| `invoice.payment_failed` | `status='past_due'` (plan unchanged until subscription event downgrades) |
| `invoice.paid` | `status='active'`, refresh `current_period_end` |

#### Entitlements (`modules/entitlements`)

| Method & Path | Auth | Request | 2xx Response | Errors | RL |
|---|---|---|---|---|---|
| `GET /api/entitlements/me` | session | — | 200 `EntitlementsDTO` | 401 | `general` |
| `POST /api/entitlements/consume` | session+csrf | `ConsumeRequest` `{metric}` | 200 `{allowed: true, remaining: number}` (-1 unlimited; atomic increment §4.2) | 403 LIMIT_EXCEEDED `{details:{limit, used, resetsAt}}` | `consume` |

#### Misc

| Method & Path | Auth | Response |
|---|---|---|
| `GET /api/health` | public | 200 `{ok: true, version: string}` (DB ping) |

### 5.4 Cross-cutting contract rules

- Optimistic concurrency: `PUT /api/projects/:id` requires `baseUpdatedAt`; mismatch → 409 and the
  client offers reload-or-overwrite (overwrite = re-PUT with fresh `baseUpdatedAt` after GET).
- All list endpoints are offset-paginated (`limit`≤100 default 50) — adequate at v1 scale.
- Ownership checks always return 404 (not 403) for other users' resources.
- Body size caps: JSON routes 5 MB (`save`/`autosave` payload cap, §7); multipart routes
  `maxPdfBytes(plan) + 1 MB` envelope, checked again post-parse.

---

## 6. Security Boundaries

### 6.1 Sessions & cookies

- Token: 32 random bytes (`crypto.getRandomValues`), base64url in cookie; DB stores only
  `sha256(token)` as `sessions.id` (DB leak ≠ session theft).
- Cookie `sid`: `HttpOnly; Secure` (prod; omitted on localhost dev); `SameSite=Lax`; `Path=/`;
  `Max-Age` 30 days, **rolling**: `expires_at` extended when > 24h old on use. Expired rows swept
  opportunistically (interval task) — expiry is enforced by the `expires_at` check on every lookup
  regardless.
- Logout deletes the row. Password change (future) deletes all user sessions.

### 6.2 Passwords

- `argon2` (argon2id), memoryCost 19 MiB, timeCost 2, parallelism 1 (OWASP baseline; constants in
  `auth/password.ts`). Verify is constant-time by construction; unknown-email login path runs a
  dummy verify to blunt timing/user-enumeration. Register returns 409 for duplicates (acceptable
  enumeration trade-off for UX; rate-limited).

### 6.3 CSRF

Defence in depth, enforced by `plugins/csrf.ts` on **every non-GET route except the Stripe
webhook**:
1. **Origin check**: `Origin` (fallback `Referer`) must equal `APP_ORIGIN`; absent+non-GET → 403.
2. **Double-submit token**: on session creation, random `csrf_token` stored in the session row and
   set as cookie `csrf` (NOT HttpOnly, `SameSite=Lax`, `Secure`). Client sends it back as
   `X-CSRF-Token`; server compares against the session row (timing-safe). Mismatch → 403 `CSRF`.
`SameSite=Lax` is the third layer. GETs are strictly side-effect-free.

### 6.4 Stripe webhook verification + idempotency

- Route registered with raw body (`fastify-raw-body`, route-scoped). Verify with
  `stripe.webhooks.constructEvent(rawBody, sigHeader, STRIPE_WEBHOOK_SECRET)`; failure → 400,
  nothing persisted.
- Idempotency: `INSERT INTO stripe_webhook_events (id, type, payload) … ON CONFLICT (id) DO NOTHING`.
  Zero rows inserted → duplicate → 200 immediately. Then, in one transaction: apply the handler,
  set `status='processed'`. Handler throw → `status='failed'` + `error`, respond 500 so Stripe
  retries (retry re-processes because we allow reprocessing rows whose status ≠ 'processed').
- **Out-of-order guard**: each handler compares Stripe `event.created` against
  `billing_accounts.last_stripe_event_at`; older events are recorded `status='skipped'` and return
  200. Unhandled event types → `status='skipped'`, 200.

### 6.5 Rate limiting

`@fastify/rate-limit`, in-memory store (single-instance v1; **R3** notes Redis swap for
horizontal scale). Keyed by session id when present else IP. Policies (route-scoped):

| Policy | Limit | Applies to |
|---|---|---|
| `auth` | 5/min per IP **and** 10/hour per lower(email) (custom key) | register, login |
| `general` | 120/min | default session routes |
| `save` | 30/min | PUT project |
| `autosave` | 12/min | autosave |
| `upload` | 10/hour | project create, merge-document |
| `download` | 60/min | document content |
| `consume` | 30/min | entitlements consume |
| `billing` | 10/hour | checkout, portal |

429 responses use the `RATE_LIMITED` envelope with `retry-after`.

### 6.6 Entitlement middleware design

```
resolveEntitlements(userId) -> EntitlementsDTO        // entitlements/service.ts
  billing = SELECT … FROM billing_accounts WHERE user_id=…
  plan    = effectivePlan(billing)   // 'premium' iff plan='premium' AND status ∈ {active,trialing,past_due}
                                     // AND (current_period_end IS NULL OR current_period_end > now())
  limits  = PLAN_LIMITS[plan]        // constant from @pdfsuite/shared — single source (§7)
  usage   = counts from projects + usage_counters (current UTC month)
```
- `requireAuth` (preHandler): loads session→user or 401. Decorates `request.user`.
- `requirePlan('premium')` (preHandler factory): calls `resolveEntitlements`; not premium → 402
  `PLAN_REQUIRED`. Used on any premium-only route (e.g. autosave when configured premium-only).
- **Inline enforcement** for value-dependent limits (size/pages/count/tools) happens in the
  service layer with `limits` in hand — see enforcement matrix §7.2.
- Never cached across requests (single SELECT is cheap); never read from client input.

### 6.7 Trusted-vs-untrusted boundary (normative list)

Server re-derives, never trusts from the client: plan/entitlements; file size (`bytes.length`)
and page count (server-side `pdf-lib` load) of uploads; project/annotation payload validity
(Zod + §4.5/§4.6 referential checks); ownership (every query filtered `owner_id = session.user`);
usage counts. The client MAY receive all of these for UI (via `GET /api/entitlements/me`) — they
are a mirror, not an authority.

### 6.8 Secrets & env handling

- Secrets only in env vars, loaded once by `apps/api/src/env.ts` (Zod-validated; boot fails loudly
  on missing/invalid). Nothing secret is ever imported by `apps/web`; Vite exposes only `VITE_*`.
- Stripe publishable key is not needed in v1 (Checkout redirect URL comes from the API), so the
  frontend holds **zero** Stripe config.

### 6.9 `.env.example` (canonical variable list)

```bash
# --- runtime ---
NODE_ENV=development                  # development | production | test
PORT=3000
APP_ORIGIN=http://localhost:5173      # exact Origin allowed for CSRF/CORS + Stripe redirect base
LOG_LEVEL=info

# --- database ---
DATABASE_URL=postgres://user:pass@host:5432/pdfsuite
                                      # tests/e2e use: pglite://memory  (client.ts switches driver)
MIGRATE_ON_START=true

# --- sessions ---
SESSION_TTL_DAYS=30

# --- stripe ---
STRIPE_SECRET_KEY=sk_test_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
STRIPE_PRICE_PREMIUM_MONTHLY=price_xxx
STRIPE_FAKE=false                     # true in e2e: in-process fake (billing/stripeFake.ts), no network

# --- web (apps/web/.env) ---
VITE_API_ORIGIN=http://localhost:3000
```

---

## 7. Plans & Entitlements

### 7.1 Limits table (CANONICAL — `PLAN_LIMITS` in `@pdfsuite/shared/src/entitlements.ts`)

`-1` = unlimited. Metered windows are UTC calendar months.

| Limit key | Free | Premium |
|---|---|---|
| `maxPdfBytes` (per uploaded document) | 10 MB (10_485_760) | 100 MB (104_857_600) |
| `maxPages` (total project pages incl. merged) | 50 | 2000 |
| `maxProjects` (saved projects) | 3 | 500 |
| `exportsPerMonth` (PDF + DOCX combined) | 5 | -1 |
| `comparisonsPerMonth` | 3 | -1 |
| `maxAnnotationsPerProject` | 500 | 10000 |
| `maxSavePayloadBytes` (JSON payload) | 2 MB | 5 MB |
| `allowedTools` | `pen, highlighter, rect, comment, line` | all ten `ToolId`s (adds `text-highlight, text-underline, text-strikeout, link, signature`) |
| `autosave` | false (manual Save only) | true |
| Compare feature (Stage 6) | metered by `comparisonsPerMonth` | unlimited |
| Revision retention | 10 manual | 10 manual + 3 autosave |

### 7.2 Enforcement matrix — every limit, both sides

| Limit | Server enforcement (authoritative) | Client surfacing (advisory) |
|---|---|---|
| PDF size | `POST /projects`, `POST /:id/documents`: multipart cap + `bytes.length` check → 403/413 | pre-upload check in file picker; upsell dialog |
| Page count | same routes: server `pdf-lib` page count; `PUT` save: `pages.length ≤ maxPages` | organiser blocks adding pages past limit |
| Saved projects | `POST /projects`, `POST /:id/copy`: `COUNT(projects WHERE owner)` inside the insert transaction → 403 | dashboard meter; Save As disabled at cap |
| Exports/month | `POST /entitlements/consume {metric:'export'}` atomic increment (§4.2) → 403; the export UI requires a grant *before* running pdf-lib | export dialog shows remaining; disabled at 0 |
| Comparisons/month | same, `metric:'comparison'`, required before diff run | compare screen shows remaining |
| Tools by plan | `PUT`/`POST` save + autosave: reject payload containing `annotation.tool ∉ allowedTools` → 403 FORBIDDEN `{details:{tool}}` | premium tools locked in toolbar with upsell |
| Annotations/project & payload bytes | save/autosave: array length + serialized byte length → 403/413 | counter in sidebar |
| Autosave | `POST /:id/autosave`: `requirePlan` behavior via `limits.autosave` → 402 PLAN_REQUIRED | autosave toggle hidden on free |
| Premium routes generally | `requirePlan('premium')` preHandler | route guard redirects to /pricing |

Client-side-only actions (export/compare execution) are gated by the consume grant; see §1.2
honest-boundary note and R1.

### 7.3 Plan resolution rule (canonical)

`effectivePlan = 'premium'` iff `billing_accounts.plan='premium'` AND
`status ∈ {'active','trialing','past_due'}` AND (`current_period_end IS NULL OR current_period_end > now()`).
Otherwise `'free'`. `cancel_at_period_end=true` keeps premium until `current_period_end` (resume
via Billing Portal flips it back — handled by `customer.subscription.updated`).

---

## 8. Staged Build Plan

Global definition of done per stage: typecheck+lint clean; listed tests green in CI; no console
errors on happy path; error states render the envelope `message`.

### Stage 1 — Foundation: auth, DB, billing, entitlements, minimal dashboard
- **Goal:** a deployable skeleton proving the whole trust model: register → free limits → Stripe test checkout → webhook → premium limits.
- **Deliverables:** monorepo scaffold (§3); full schema + migrations (§4); auth module (register/login/logout/me, cookies, CSRF, rate limits); billing module (checkout, portal, subscription) + webhook handlers + idempotency ledger; entitlements module (me, consume) + `requirePlan`; projects table + minimal Save/Load (create with upload, get, list, delete — enough to prove gating); web: auth pages, dashboard showing plan badge/usage meters/project list, pricing page with Checkout button, billing-status panel.
- **Depends on:** —
- **Acceptance criteria:** new user is `free/none`; free user hitting 4th project create gets 403 `LIMIT_EXCEEDED`; posting the signed `checkout.session.completed` + `customer.subscription.created` fixtures flips `GET /entitlements/me` to premium with no client involvement; replaying the same event changes nothing; tampered signature → 400 and no DB write; all non-GET without CSRF header → 403.
- **Tests:** *(unit)* password hash/verify; effectivePlan matrix (every status × period-end); PLAN_LIMITS shape. *(integration — PGlite + inject)* register/login/logout/me happy+error paths; session expiry & rolling; CSRF reject/accept; login rate limit 429; project count limit; upload size/page-count rejection (fixture PDFs); webhook: valid sig processed / bad sig 400 / duplicate skipped / out-of-order skipped / each handled event mutates billing correctly; consume increments and caps atomically (parallel calls). 

### Stage 2 — PDF viewer
- **Goal:** open and read large PDFs smoothly, no persistence changes.
- **Deliverables:** `pdf-engine`: `coords.ts`, `history.ts`, doc loading; web viewer: picker + drag-drop, virtualized continuous scroll (windowed page mounts; render on intersection; canvas released when > N pages off-screen), page-count display + jump input, prev/next page, zoom controls (buttons + % input + fit-width/fit-page), keyboard nav (PgUp/PgDn/arrows/Home/End, +/- zoom), back/forward **document-navigation** buttons driven by `NavigationHistory` (push on jump/link/thumbnail navigation; wired to browser history via `history.pushState` for jump-type entries so browser back also works).
- **Depends on:** Stage 1 (shell, routing).
- **Acceptance criteria:** 150-page PDF scrolls without >2 canvases per viewport rendered eagerly; jump→back returns to prior page; browser back mirrors in-document back for jump entries; all controls keyboard-reachable.
- **Tests:** *(unit)* coords round-trip at zoom {0.5,1,2} × rotation {0,90,180,270}; NavigationHistory push/back/forward/truncate-on-new-branch. *(e2e)* open 150-page fixture, jump to page 120, assert visible page + only windowed canvases mounted; back/forward buttons and browser-back restore pages (**navigation-history test**).

### Stage 3 — Annotations
- **Goal:** full vector annotation editing with the canonical shape.
- **Deliverables:** `pdf-engine`: `annotationOps.ts` (per-page undo/redo command stacks, hit-testing, selection/edit), `smoothing.ts`, `eraser.ts` (splits point-list strokes at erase intersections; adjustable radius); web: separate canvas / text layer / annotation layer per page (annotation layer redraws alone during drawing); all ten tools (pen smoothed; highlighter with `multiply` blend; text-layer highlight/underline/strikeout via text-layer selection → quads; rect hollow/filled; comment; URL region; signature uploaded (PNG data-URI, placed as bounds) or drawn (points); line with Shift 0/45/90 constraint); author attribution from displayName; sidebar listing annotations with date filter, click-to-navigate, edit/delete; clear page; Save/-payload integration (annotations persist via Stage 1 endpoints).
- **Depends on:** Stage 2 (viewer, coords).
- **Acceptance criteria:** drawing at any zoom stores identical PDF-point coords (verified by zoom-change redraw staying anchored); undo/redo isolated per page; eraser splits a stroke into two annotations preserving style; free user sees premium tools locked and server rejects a forged premium-tool save.
- **Tests:** *(unit)* AnnotationSchema accept/reject matrix; **coordinate conversion** of drawn stroke (screen@zoom→PDF→screen@other-zoom); undo/redo stack semantics incl. clearPage; eraser geometry (split counts, endpoint preservation); shift-constraint snapping. *(integration)* save payload with premium tool on free plan → 403; annotation count limit → 403. *(e2e)* draw pen + rect, save, reload project, annotations reappear at same coords.

### Stage 4 — Document management & persistence completion
- **Goal:** page organisation + full Save/Save As/autosave/recovery.
- **Deliverables:** `pdf-engine/pageSequence.ts` (all ops + annotation.page remap §4.6); web organiser: thumbnail grid + panel, drag-and-drop reorder, multi-select moves, rotate/duplicate/delete, merge via second upload (`POST /:id/documents` role=merged) and insert; numbering shown as current-position (and original source number in tooltip); Save (PUT with baseUpdatedAt + conflict UI), Save As (`POST /:id/copy`), autosave loop (premium; debounced 30 s after dirty, `POST /:id/autosave`), recovery prompt on open when `latest-autosave` is newer than `updatedAt`; revisions list + restore.
- **Depends on:** Stages 1–3.
- **Acceptance criteria:** reorder+rotate+duplicate+delete+merge → Save → reload reproduces exact sequence with annotations attached to the right pages; Save As leaves the original untouched; killing the tab mid-edit (premium) → reopen offers recovery restoring the autosaved state; concurrent second-tab save triggers 409 flow.
- **Tests:** *(unit — the **page ordering/rearrangement** suite)* every pageSequence op × annotation remap (move shifts indices; delete drops annots; duplicate deep-copies with new ids; multi-select move preserves relative order). *(integration)* **save/save-as**: PUT persists pages+annotations+settings+metadata and appends manual revision; copy creates an independent project sharing documents; PUT with stale baseUpdatedAt → 409; autosave premium-only (free → 402), retention pruning (11th manual / 4th autosave pruned); restore endpoint. *(e2e)* **reopening**: full organise→save→reopen flow; **autosave recovery**: edit, wait for autosave, close without save, reopen, accept recovery, assert state.

### Stage 5 — Export, print, share, project continuity
- **Goal:** get work out, never rasterising vectors.
- **Deliverables:** `pdf-engine/exportPdf.ts`: pdf-lib rebuild — copy pages across source documents per `pages` order (`copyPages`), apply rotation, draw annotations as vector ops (pen/line/rect via `drawSvgPath`/`drawLine`/`drawRectangle`; highlighter with multiply blend-mode ExtGState; text markups from quads; comments as PDF Text/FreeText annotations; signatures embedded PNG or vector path; **URL regions as real Link annotations with URI actions**; original in-PDF links survive because pdf-lib page copy preserves the /Annots of copied pages), write docMetadata; `exportDocx.ts`: pdf.js `getTextContent` per selected page → `docx` paragraphs (page-break separated) → Blob; Print via hidden iframe of exported blob; Web Share API (`navigator.share` with files) with anchor-download fallback; export dialog (all/selected pages, PDF/DOCX) gated by `consume('export')`; dashboard project list → reopen and continue editing (completes the loop from Stage 4).
- **Depends on:** Stages 3–4.
- **Acceptance criteria:** exported PDF opens in an external viewer with annotations vector-crisp at 800% zoom, correct page order/rotation, working clicked links (original + URL-region), signature intact; DOCX contains selected pages' text; free user's 6th export of the month is blocked server-side (grant denied) and surfaced client-side.
- **Tests:** *(unit — Node, pdf-lib both ways)* **exports**: export fixture project → reload output with pdf-lib and assert page count/order, rotations, presence of Link annotation with URI, metadata; DOCX builder produces parseable file with expected text per page. *(integration)* consume 'export' cap → 403 on 6th. *(e2e)* export triggers download of valid PDF; project reopen from list continues editing.

### Stage 6 — Compare
- **Goal:** two-document diff, text-primary + raster-secondary.
- **Deliverables:** compare setup (two pickers, page-range selectors `1-5,8`), grant via `consume('comparison')`; `pdf-engine/textDiff.ts`: pdf.js text extraction (words with page positions) → jsdiff `diffWordsWithSpace` → `DiffResult {pagePairs, hunks[], counts}`; views: unified & side-by-side, insertions green, deletions red struck; diff-count summary; next/previous diff navigation; back/forward buttons for diff-result navigation reusing `NavigationHistory` (entries = {pairIndex, hunkIndex}), synced to compared-page scroll positions; `rasterCompare.ts`: render both pages at identical scale to offscreen canvases → per-pixel delta → tinted overlay mask marking mismatches, per-page toggle text/raster mode.
- **Depends on:** Stage 2 (viewer/history), Stage 1 (metering).
- **Acceptance criteria:** known fixture pair reports exact expected insert/delete counts; next/prev walks every hunk in order; back returns to previously viewed diff and restores scroll; raster mode highlights a moved image the text mode misses; free user's 4th comparison blocked.
- **Tests:** *(unit)* range parser; textDiff on fixture strings (counts, hunk boundaries, whitespace stability); pixel-delta on synthetic ImageData (threshold, mask coords); NavigationHistory reuse for diff entries. *(integration)* consume 'comparison' cap. *(e2e)* full compare flow on two fixture PDFs: counts shown, navigation works, mode toggle switches overlay, **navigation history** back/forward across diff results.

### Required-test checklist → location
auth (S1 int), entitlements (S1 unit+int), webhooks (S1 int), coordinate conversion (S2/S3 unit),
save/save-as (S4 int), reopening (S4 e2e), autosave recovery (S4 e2e), page ordering (S4 unit),
rearrangement (S4 unit+e2e), navigation history (S2+S6 unit+e2e), exports (S5 unit+e2e), and the
**end-to-end subscription-gating flow** (S1→S5 capstone e2e): register → hit free export limit →
checkout via `STRIPE_FAKE` → fake emits signed webhook into the API → UI shows Premium → export
succeeds without grant denial.

---

## 9. Testing & CI Strategy

### 9.1 Layers

| Layer | Tooling | Scope |
|---|---|---|
| Unit | Vitest (Node env; `happy-dom` where DOM APIs needed) | shared schemas, entitlement math, pdf-engine (coords, pageSequence, eraser, history, diff, export via pdf-lib in Node), api services |
| Integration | Vitest + `app.inject()` + **PGlite** | every endpoint contract, auth/CSRF/rate-limit, webhooks, limits |
| E2E | Playwright (Chromium) | the flows listed per stage; API runs with `DATABASE_URL=pglite://memory`, `STRIPE_FAKE=true` |

### 9.2 Environment-constraint answers

- **No Postgres server:** `createDb` recognises `pglite://memory` and constructs
  `drizzle(new PGlite())`; `makeTestApp()` (in `apps/api/src/test/helpers.ts`) makes a fresh
  PGlite, runs the real committed migrations, builds the app with DI. One instance per test file;
  Vitest parallelism is safe because nothing is shared.
- **No Stripe CLI / network:** (a) unit/integration mock the `stripe` SDK via the DI seam
  (`buildApp({stripe})`) — assertions on `checkout.sessions.create` args etc.; (b) **webhook
  fixtures**: JSON event bodies in `test/fixtures/stripe/`, signed at test time with
  `stripe.webhooks.generateTestHeaderString({payload, secret})` using the test
  `STRIPE_WEBHOOK_SECRET` — exercising the *real* verification code path; (c) e2e uses
  `stripeFake.ts`: an in-process fake that returns a fake checkout URL and, when the test "pays",
  POSTs correctly-signed events to the app's own webhook endpoint — so the full
  checkout→webhook→entitlement pipeline runs with zero network.
- **No Docker:** nothing requires it; Playwright installs browsers via `pnpm exec playwright install chromium --with-deps`.
- **PDF fixtures:** small deterministic PDFs generated by a committed script
  (`apps/api/test/fixtures/make-pdfs.ts`, pdf-lib) at pretest — includes 150-page doc, 51-page doc
  (free-limit breach), >10 MB doc, encrypted doc, and Stage 6 text pair.

### 9.3 Conventions

- Tests colocated as `*.test.ts`; e2e in `apps/web/e2e/`.
- `pnpm test` = unit+integration workspace-wide, **no services required**. `pnpm test:e2e` builds
  web, boots api (PGlite+fake), runs Playwright.

### 9.4 CI (GitHub Actions, `.github/workflows/ci.yml`)

Jobs on push/PR: (1) `setup` — pnpm install, cache; (2) `lint` + `typecheck`; (3) `test` (Vitest);
(4) `e2e` (Playwright, Chromium, artifacts on failure); (5) `build` — all packages. No services,
no containers. Node 24.

---

## 10. Risks & Open Questions

| # | Risk / question | Position |
|---|---|---|
| R1 | Client-side export/compare can be run without a grant by a tampered client. | Accepted (P1 consequence). Enforcement point is the metered grant + all persistence. Revisit only if metering becomes revenue-critical (would require server-side processing, violating P1). |
| R2 | `bytea` storage: 100 MB blobs inflate DB size/backups; row fetch is memory-spiky. | Accepted for v1 (no object store available). Mitigation path pinned: replace `documents.content` with `storage_key`, stream from object storage behind the unchanged `GET …/content`. |
| R3 | In-memory rate limiting and PGlite-only tests assume single API instance. | v1 deploys one instance. Scale-out checklist: Redis rate-limit store, sticky-free sessions already OK (DB-backed), CI unchanged. |
| R4 | Stripe status model is richer than our enum (paused, incomplete_expired…). | Unknown statuses map to `'unpaid'`-equivalent handling: recorded raw in `status` if in enum else treated as not-premium by §7.3; webhook rows keep full payload for audit. |
| R5 | pdf.js text-layer quality varies (scanned/й-encoded PDFs) → Stage 3 text markup and Stage 6 text diff degrade. | Raster compare is the designed fallback (Stage 6 secondary); text-markup tools disable when a page has no text items. No OCR in scope. |
| R6 | Autosave payload frequency vs 2–5 MB payloads on slow links. | Debounce 30 s + skip-if-clean + rate limit 12/min; revision pruning bounds storage. If insufficient: delta-encode later (schema_version bump). |
| R7 | Browser memory on 100 MB / 2000-page docs. | Viewer virtualisation + canvas release are mandatory engineering constraints (Stage 2 acceptance). Premium page cap 2000 chosen to stay within pdf.js practical limits. |
| OQ1 | Annual pricing / multiple price points? | Foundation supports N prices trivially (env var per price); v1 ships monthly only. |
| OQ2 | Email verification & password reset? | Out of v1 scope (no mail infra in env). Schema needs no change (add `email_verified_at` column later). Register is rate-limited to blunt abuse. |
| OQ3 | Sharing/collaboration (multi-author annotations)? | Not in v1; `author` field already carries attribution so future share features don't break the shape. |
| OQ4 | GDPR delete/export. | `ON DELETE CASCADE` chains from `users` cover erasure; an account-deletion endpoint is a Stage-1-adjacent nice-to-have, not pinned. |

---

## 11. Reconciliation & Cross-Spec Amendments

Authoritative resolutions after the two downstream specs (`01-frontend-pdf-engine.md`,
`02-export-compare.md`) were written. Where any downstream spec disagrees with the rows below,
**these rows win** (foundation is canonical). Implementer (Sonnet) applies these.

| ID | Item | Canonical resolution |
|---|---|---|
| **A-RECT** | Filled vs hollow rectangle. 01 used `thickness:0 ⇒ filled`; 02 used a `fill` boolean. | **Add `fill?: boolean` to `AnnotationSchema` (§5.2), `rect`-only.** `fill:true` → filled with `color` at `opacity`, border iff `thickness>0`; absent/false → hollow stroke of `color`/`thickness`. Hit-testing/eraser/export key off `fill`, **not** `thickness===0`. Supersedes 01 §16-A1. 02 §1.5.3 already conforms. |
| **A-ERASER** | Is the eraser a tool? | **No.** The eraser is an interaction/edit *mode*, not a `ToolId`; the §5.2 `ToolId` enum (ten values) is unchanged and already excludes it. Available on **all** plans (it removes data, never a premium tool). |
| **A-NAVHIST** | `history.ts` shape. | **`NavigationHistory<T>` is generic.** Reused by the viewer (`T = {page, scrollFrac, kind}`) and compare (`T = {pairIndex, hunkIndex}`). Same push / back / forward / branch-truncate / `updateCurrent` semantics; only jump/link/thumbnail entries mirror to browser history. |
| **A-PENSTROKE** | What pen/signature data is persisted. | Persisted stroke = **smoothed, simplified centerline point list** (not a variable-width outline) in `pointsOrBounds.points`. A drawn (multi-stroke) signature is **one `Annotation` per stroke**, committed together as one undo command; each is `tool:'signature'`, `points` variant. Uploaded signature = single `bounds` annotation, `content` = PNG data-URI. |
| **A-PAGERANGE** | Range parser location. | New file `packages/pdf-engine/src/pageRange.ts` (added to §3). Grammar `"1-5,8"`, 1-based inclusive, whitespace-tolerant, typed errors (`SYNTAX/OUT_OF_BOUNDS/REVERSED/EMPTY`). |
| **A-GRANT** | Metering semantics for client-side export/compare. | `consume('export'|'comparison')` is obtained **before** any pdf-lib/diff work and **once** per generation (delivery/retry within the same dialog reuses the held grant). A failed or user-cancelled run **still consumes** the unit (no refund endpoint in v1). Both actions require sign-in (`consume` is `session+csrf`). Refines §7.2 / §1.2. |
| **A-SPELLING** | "organiser" vs "organizer". | Standardize on **`organizer`** everywhere (dir, store, prose). Remaining prose uses of "organiser" in §7.2/Stage-4 are equivalent. |
| **A-DOCSET** | Downstream doc numbering. | The architecture set is: `00-foundation.md`, `01-frontend-pdf-engine.md`, `02-export-compare.md`. Billing lifecycle + deploy/ops live in this foundation (§5–§6, §9); a dedicated `03-billing-ops.md` is optional future work, not required for implementation. |

---

*End of foundation. The canonical architecture set is `00-foundation.md` (this file — data model,
API, security, entitlements, staged plan, reconciliation), `01-frontend-pdf-engine.md` (viewer /
annotation / organizer UX + pdf-engine internals), and `02-export-compare.md` (export + compare
engines). All downstream specs and the implementation MUST conform to §3 names, §4 schema, §5
contracts, §5.2.1 coordinates, §7 limits, and §11 reconciliations.*
