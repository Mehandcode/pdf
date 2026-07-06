# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**PDFSuite** — a SaaS PDF tool (annotate, organize/extract, compare) with Free/Premium plans billed via Stripe. pnpm monorepo, TypeScript strict everywhere, Node 24, pnpm 9.

## The source of truth is `docs/architecture/`

`docs/architecture/00-foundation.md` is **CANONICAL** — data model (full Postgres DDL), API surface, security model, entitlements, and the staged build plan. `01-frontend-pdf-engine.md` (viewer/annotate/organizer) and `02-export-compare.md` (export + diff) conform to it. **Read the relevant section before changing contracts, the data model, or the security/entitlement logic** — deviations from the foundation are supposed to be explicit amendments, not silent drift. Section references like "§5.2" or "§7.2" throughout the code point back into these docs.

An in-progress expansion (image documents/insertion, compression/blur/**true redaction**, OCR/editable text) is specced in `docs/superpowers/specs/2026-07-06-*` — start with `…-00-overview-and-reconciliation.md`. Those are amendments to the foundation, not replacements. WS1 (Recent Files + UX polish) and the WS2 object-model backend are implemented; the image/OCR front-ends are pending.

## Commands

```bash
pnpm install                 # pnpm 9 via corepack; run `corepack enable` first if missing
pnpm run typecheck           # tsc --noEmit across all 4 packages (-r)
pnpm run test                # vitest run across all packages
pnpm run build               # tsc (api) + vite build (web)
pnpm run lint                # eslint

# One package / one test:
pnpm --filter @pdfsuite/api run test
pnpm --filter @pdfsuite/pdf-engine exec vitest run src/eraser.test.ts     # single file
pnpm --filter @pdfsuite/pdf-engine exec vitest run -t "endpoint preservation"  # single test by name

# Database (real Postgres only; migrations are committed .sql, reviewed like code):
pnpm run db:generate         # drizzle-kit: diff schema.ts -> new migration
pnpm run db:migrate          # apply migrations
```

### Running the app locally (zero-setup)

The API reads `process.env` directly — **there is no dotenv loader**, so pass env inline. It supports an in-memory database and a fake Stripe so no Postgres/Stripe account is needed:

```bash
DATABASE_URL='pglite://memory' STRIPE_FAKE='true' pnpm --filter @pdfsuite/api run dev   # :3000, runs migrations on start
pnpm --filter @pdfsuite/web run dev                                                      # :5173, proxies /api -> :3000
```

`pglite://memory` is ephemeral (data resets on restart). For persistence, point `DATABASE_URL` at real Postgres and run `pnpm run db:migrate`. In fake-Stripe mode the Upgrade button cannot grant premium (no real Checkout, no webhook) — to promote an account, POST a signed `checkout.session.completed` webhook (`client_reference_id = userId`) using `stripe.webhooks.generateTestHeaderString`, exactly as `apps/api/src/modules/webhooks/webhooks.test.ts` does.

## Architecture

### Package dependency graph (respect this order when building/refactoring)

```
@pdfsuite/shared      Zod contracts — schemas ARE the types (z.infer) AND the runtime validators.
   ├── @pdfsuite/pdf-engine   Framework-agnostic client PDF logic. NO React.
   ├── @pdfsuite/api          Fastify backend. Never imports pdf-engine.
   └── @pdfsuite/web          React 18 + Vite SPA. Depends on shared + pdf-engine.
```

`shared` is the contract package: every request/response body, the `Annotation`/`PageRef` shapes, `PLAN_LIMITS`, and error envelope live here as Zod schemas. Both the API (validation/enforcement) and the web/pdf-engine (types + advisory UI) import them. **Do not hand-duplicate DTOs or rename these identifiers** — everything downstream imports the exact names.

**Two parallel content models, don't conflate them.** `AnnotationSchema` (pinned) is for pen/rect/highlight/text-markup marks. `DocObjectSchema` (`objects.ts`, WS2) is a separate additive discriminated union on `ProjectPayload.objects` for non-annotation page objects — currently `image`, with `blur`/`redaction` (WS3) and `text` (WS4) slotting in as new variants. Object geometry follows the same rules as annotations (PDF points, lower-left, `object.page` indexes `pages[]` and is remapped by `pageSequence`). Inserted-image bytes live in the `project_assets` table (never inline in the payload — that would breach `maxSavePayloadBytes`); image objects carry an `{assetId, sha256, …}` ref, and the client fetches bytes via `projectsApi.assetContentUrl`/`getAssetContent`. The pure object engine helpers are `objectGeometry`/`objectHitTest`/`wrapImageAsPdf` in `pdf-engine`.

### Core principle: client-first, server-untrusting

- **All PDF work runs in the browser** (pdf.js render, pdf-lib export, jsdiff compare). The server never renders or transforms PDFs — it only persists project state on Save/autosave, and validates uploads (page count/size via a direct `pdf-lib` load in `apps/api/src/modules/projects/limits.ts`).
- **The client is advisory-only for entitlements.** Plan, limits, and usage are re-derived server-side on every path that matters (`resolveEntitlements` in `entitlements/service.ts`, inline limit checks in service layers). UI gating (locked premium tools, upsells) is cosmetic; the server re-checks on save/upload/consume. Never trust a plan/limit value from the client.
- Metered actions (export, comparison) require `POST /api/entitlements/consume` **before** the client runs the engine (atomic `ON CONFLICT` counter increment; free caps enforced there).

### Backend (`apps/api`)

- **Driver-swap DB**: `db/client.ts` returns node-postgres (prod) or PGlite (`DATABASE_URL === 'pglite://memory'`, used by every test) from the *same* Drizzle `schema.ts`. Tests run real migrations against a fresh in-memory PGlite per file — no DB server, no Docker.
- **DI for testability**: `buildApp({db, stripe, env})` takes injected deps; tests use `app.inject()` (no open port) with a Stripe fake. `makeTestApp()` in `src/test/helpers.ts` is the entry point.
- Auth is hand-rolled DB-backed sessions (SHA-256 of a random token as the row id; argon2id passwords) + CSRF double-submit (Origin check + `X-CSRF-Token` vs the `csrf` cookie) on every non-GET except the Stripe webhook.
- Stripe webhooks are **idempotent** (event-id ledger, `ON CONFLICT DO NOTHING`) with an out-of-order guard (`last_stripe_event_at`); the raw-body route is exempt from CSRF/session. Entitlements/plan are only ever written by verified webhooks (+ the free default at registration).

### Client PDF engine (`packages/pdf-engine`)

Framework-agnostic and mostly pure so it is Node-unit-testable (160 tests). The React layer in `apps/web` **orchestrates** these — do not reimplement geometry/undo/diff in components.

- **Coordinate convention (canonical, §5.2.1)**: all stored geometry is in **PDF points, origin bottom-left, y-up** (matches pdf-lib 1:1). Conversion happens only at the drawing surface via `coords.ts`. **Stored coordinates are never rotated** — page rotation is a display concern applied by the pdf.js viewport on screen and by pdf-lib `setRotation` on export.
- **`annotation.page` is an index into the project `pages[]` array** (not a source page). Every page-sequence op (`pageSequence.ts`) atomically remaps these indices; the server re-validates on save.
- Undo/redo is a per-page command stack (`annotationOps.ts`); commands carry full annotation copies. Any organizer page op resets the annotation stacks (they'd hold stale page indices) — the organizer has its own snapshot undo.
- `DocSourceRegistry` (`docSource.ts`) loads each source PDF once (shared by viewer, thumbnails, export, compare) and exposes `asDocumentRegistry()` for the export/compare consumers. Call `configureWorker(url)` once at web startup with the Vite `?url` pdf.js worker import (done in `apps/web/src/main.tsx`) — no CDN.

### Web app (`apps/web`)

- `src/api/client.ts` is the single typed fetch wrapper: `credentials:'include'`, auto-attaches `X-CSRF-Token` from the cookie, Zod-parses responses, throws a typed `ApiError` carrying the envelope `code` (branch on `CONFLICT`, `LIMIT_EXCEEDED`, `PLAN_REQUIRED`, etc.).
- State is zustand stores in `src/stores/` (`session`, `project`, `viewer`, `annotations`, `organizer`, `compare`).
- The viewer (`features/viewer/`) is a 3-canvas-per-page architecture (PDF raster / text layer / annotation vector + a lazy wet-ink canvas) with virtualized scrolling — the expensive PDF raster never repaints during drawing. Canvas-heavy logic is kept in pure helpers (e.g. `PageWindowManager`, `pageGeometry`) so it stays testable under jsdom.
- Save uses optimistic concurrency: `PUT` with `baseUpdatedAt`; a mismatch returns 409 and the UI offers reload/overwrite.

## Conventions

- TypeScript `strict`; no `any` to paper over type errors. Schemas using `.default()` have a narrower Output than Input — the generic API-client response param is typed `z.ZodType<T, z.ZodTypeDef, any>` to infer from the right side.
- Zod schema exports end in `Schema`; the inferred type drops the suffix (`AnnotationSchema` → `type Annotation`).
- Rect annotations use the canonical `fill?: boolean` flag (supersedes the older thickness-based hollow encoding).
- The **Highlight tool is a web-only preset**, not a `ToolId`: it commits as a canonical `rect { fill:true, thickness:0 }` via the single exit point `features/annotate/commit.ts`. `'highlight'` never reaches the payload. The sidebar re-derives it for display via `displayKind` in `sidebarFilters.ts`.
- `PLAN_REQUIRED` maps to HTTP **402**; oversize PDF upload → 403 `LIMIT_EXCEEDED`; oversize save payload → 413 `PAYLOAD_TOO_LARGE`.
