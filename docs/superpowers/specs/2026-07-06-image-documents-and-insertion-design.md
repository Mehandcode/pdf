# Design — Image Documents + Image Insertion (Workstream 2)

**Date:** 2026-07-06 · **Author:** Opus (architecture; Fable credits exhausted) · **Status:** proposed
**Conforms to:** `docs/architecture/00-foundation.md` (canonical), `01-frontend-pdf-engine.md`, `02-export-compare.md`
**Product decisions applied:** professional-restraint UX; this workstream is structural (no attention/animation surface).

This spec is one of four parallel specs. It owns the **coherence spine** for the new object model
that WS3 (blur/redaction/compression) and WS4 (OCR/editable text) build on: a new additive
`objects?: DocObject[]` discriminated union on `ProjectPayloadSchema`. Here we define the union
scaffold + the `image` variant only; siblings add their variants; Opus merges at implementation.

---

## 1. Summary & scope

### In scope
- **Open a raster image (PNG/JPEG) as a first-class document** — import, view, annotate, and export
  it inside the existing editor, exactly as if it were a 1-page PDF.
- **Insert images into any page of a PDF** — place, move, resize, rotate, and position accurately in
  PDF points; persisted, undoable, and flattened into the exported PDF.
- The **shared object-model scaffold** (`objects: DocObject[]`) + asset storage that WS3/WS4 reuse.

### Explicitly out of scope (owned elsewhere)
- Image **compression, blur, and true redaction** → WS3 (`2026-07-06-image-editing-and-compression`).
  We only guarantee the `image` object can carry an optional *processed* derivative ref for WS3 to fill.
- **OCR / editable text objects** → WS4. We define the union so WS4 slots `text` in additively.
- The **Highlight ToolId** and all UX-polish/hotkey/tooltip work → WS1.

### Key constraints honored
Client-first (all image work in the browser; server only validates + persists + serves bytes) ·
stored geometry in **PDF points, lower-left origin, never rotated** (§5.2.1) · `AnnotationSchema`
stays **pinned/untouched** — images are *not* annotations · every new field is additive with a
safe default so existing saved projects (schemaVersion 1) still parse.

---

## 2. Approaches & recommendation

### 2a. Image-as-document — how a raster file enters a PDF-only pipeline

Today `DocSourceRegistry.load()` is pdf.js-only (`getDocument({data})`), the viewer/text/export
pipelines assume a `PDFDocumentProxy`, and the server's `loadPdfMeta()` (`limits.ts`) rejects
anything pdf-lib can't parse. Three ways to admit an image:

- **★ Recommended — Approach A: client-side "wrap-to-PDF" adapter, image identity preserved server-side.**
  The server stores the **original image bytes** and marks the document `sourceType:'image'`. On load,
  the client fetches the image bytes and wraps them into a **synthetic single-page PDF** (pure pdf-lib
  `embedJpg`/`embedPng` + one page sized to the image) *before* handing them to pdf.js. Everything
  downstream (viewer's 3-canvas render, text layer, annotation layer, `exportPdf`) stays 100% uniform —
  it only ever sees a PDF. Export offers **two targets** for image-origin docs: "PDF" (wrapped +
  flattened marks) and "Image (PNG/JPEG)" (raster the single page at chosen DPI — hand-off point for
  WS3 compression). *Pros:* zero downstream branching; keeps image identity so WS3 can compress/redact
  and re-emit an image; Node-testable wrap helper. *Cons:* one client-side re-wrap on open; small server
  additions (`sourceType`, image validation, content-type by type).

- Approach B: **wrap-to-PDF on the client before upload** (server sees only PDFs → *zero* server change).
  Rejected: destroys image identity — you can no longer export a redacted **JPEG** or compress "the image
  file," which are explicit legal requirements. Also bloats stored bytes (PDF-wrapped) irreversibly.

- Approach C: **native raster path in `DocSourceRegistry`** (no pdf.js for images; synthesize page sizes,
  bypass text layer). Rejected: forces every consumer (viewer, text extraction, export, compare) to
  branch pdf-vs-raster — high blast radius against pinned interfaces for little gain.

### 2b. Inserted-image storage — where the bytes live

- **★ Recommended — uploaded asset referenced by id.** An inserted image is stored as a **project asset**
  (its own table + endpoints, sibling to `documents`) and the `image` object carries only
  `{assetId, sha256, mime, naturalWidth, naturalHeight}`. *Why:* saves go through `checkSavePayloadBytes`
  (413 `PAYLOAD_TOO_LARGE`); inlining even one photo as a base64 data-URI in `ProjectPayload.annotations`/
  `objects` JSON would routinely blow `maxSavePayloadBytes`. Assets stream as binary, are cached/ETag'd
  like document content, and are shared if the same image is placed twice.
- Fallback (optional, capped): a tiny inline `previewDataUri?` (≤8 KB, downscaled) on the object for
  instant paint before the asset GET resolves. Not the source of truth.
- Rejected: inline full data-URI as primary storage (payload-limit landmine, no caching, no dedupe).

### 2c. Undo for objects — unify vs parallel stack

`AnnotationOps` is a per-page command stack over `Annotation[]`. Objects need undo too, and WS1 wires
a global **Ctrl+Z** that users expect to undo *their last action* regardless of kind.

- **★ Recommended — generalize the command model into one per-page timeline** carrying either annotation
  or object commands, so a single Undo covers marks + images + (WS4) text in true creation order. Extend
  the `Command` union with object cases and have the store apply them against the right slice. Keeps one
  reset path on page-sequence ops.
- Alternative: a parallel `ObjectOps` class mirroring `AnnotationOps`. Simpler to land, but then Ctrl+Z
  needs a coordinator to pick which stack to pop by timestamp — effectively re-implementing the unified
  timeline with more moving parts. Recommended only if the unified refactor proves too large for one stage.

---

## 3. Architecture & data flow

```
Import image ──► [web] read File ──► POST /projects (sourceType=image, original bytes)
                                          │
Open project ──► GET .../documents/:id/content (image/*) ──► [engine] wrapImageAsPdf() ──► pdf.js
                                          │                         (synthetic 1-page PDF)
                                          ▼
                         viewer / text layer / annotation layer  (unchanged, PDF-uniform)

Insert image ─► [web] file ─► POST /projects/:id/assets ─► {assetId}
             ─► create ImageObject{page,bounds,assetId} ─► objects[] (+ command on undo timeline)
             ─► [engine] objectHitTest / resize-handle geometry (pure) ◄─ ObjectLayer canvas

Export ──► exportPdf({registry, pages, annotations, objects, assets}) ──►
           copy pages → draw objects (embed image at bounds) → draw annotations → serialize Blob
```

- **shared** — owns `DocObjectSchema`/`ImageObjectSchema`, `ProjectPayload.objects`, `AssetRefDTO`,
  and the document `sourceType`. Schemas ARE the validators used by both API and web.
- **pdf-engine** (no React) — `wrapImageAsPdf` (image→1-page PDF), `objectGeometry`/`objectHitTest`
  (pure, unit-tested), export drawing of image objects, and object index remap inside `pageSequence`.
- **api** — `project_assets` table + two endpoints, image upload validation, and save-time referential
  validation of `objects`/assets. Server never *renders* images — it validates + serves bytes.
- **web** — Insert-Image tool, asset upload, the selectable/movable/resizable `ObjectLayer`, the
  open-image import flow, and the image-origin export targets.

---

## 4. Contract changes (all additive — amendments to foundation)

### 4.1 `packages/shared` — new object model (§5.2 amendment)
```ts
// objects.ts (NEW) — non-annotation page objects. Geometry in PDF points, lower-left, never rotated.
export const ImageObjectSchema = z.object({
  id: z.string().uuid(),
  type: z.literal('image'),
  page: z.number().int().min(0),          // index into ProjectPayload.pages[] (same binding rule §4.6)
  bounds: RectPtsSchema,                    // {x,y,width>0,height>0} lower-left, PDF points
  rotation: z.number().default(0),          // object rotation (deg, cw) — separate from page rotation
  opacity: z.number().min(0).max(1).default(1),
  asset: z.object({                         // → project_assets row
    assetId: z.string().uuid(),
    sha256: z.string(),
    mime: z.enum(['image/png', 'image/jpeg']),
    naturalWidth: z.number().int().positive(),
    naturalHeight: z.number().int().positive(),
  }),
  processedAssetId: z.string().uuid().optional(), // WS3 fills (compressed/redacted derivative)
  previewDataUri: z.string().optional(),          // ≤8KB downscaled paint-ahead (optional)
});
export type ImageObject = z.infer<typeof ImageObjectSchema>;

// Discriminated union scaffold — WS3 adds 'blur'|'redaction', WS4 adds 'text'.
export const DocObjectSchema = z.discriminatedUnion('type', [ImageObjectSchema /*, …siblings */]);
export type DocObject = z.infer<typeof DocObjectSchema>;
```
```ts
// project.ts — ProjectPayloadSchema gains (default keeps old saves valid):
objects: z.array(DocObjectSchema).default([]),
// DocumentRefDTOSchema gains:
sourceType: z.enum(['pdf', 'image']).default('pdf'),
```

### 4.2 `packages/shared` — asset DTO + plan capability
```ts
export const AssetRefDTOSchema = z.object({
  id: z.string().uuid(), mime: z.enum(['image/png','image/jpeg']),
  sizeBytes: z.number(), sha256: z.string(),
  width: z.number().int().positive(), height: z.number().int().positive(),
});
export const CreateAssetResponseSchema = z.object({ asset: AssetRefDTOSchema });
```
`PlanLimits` (entitlements.ts) gains additive fields: `canOpenImages: boolean`,
`canInsertImages: boolean`, `maxAssetBytes: number`, `maxAssetsPerProject: number`. Gating is
**advisory client-side, enforced server-side** (§7.2). (Free vs premium split is a product call — a
sensible default: opening/annotating images = free; inserting images = premium.)

### 4.3 `apps/api` — assets (foundation §4.5/§5.3 amendment)
- **DB migration** `project_assets`: `id uuid pk, project_id uuid fk, mime text, size_bytes int,
  sha256 text, width int, height int, content bytea, created_at timestamptz`. Reviewed committed `.sql`.
- **`POST /api/projects/:id/assets`** (multipart `asset` field): validates PNG/JPEG (magic-byte sniff +
  decode dims via a tiny header parser — no full raster on the server), enforces `maxAssetBytes` /
  `maxAssetsPerProject` / `canInsertImages`, returns `{asset: AssetRefDTO}`.
- **`GET /api/projects/:id/assets/:assetId/content`**: streams bytes with correct `Content-Type`
  (`image/png|jpeg`), `ETag: sha256`, `Cache-Control: private`.
- **`POST /api/projects`** (image upload): when the file is an image, take `sourceType:'image'` path →
  new `loadImageMeta(bytes)` (validate + dims, `pageCount=1`) instead of `loadPdfMeta`; skip PDF checks.
- **`GET .../documents/:docId/content`**: set `Content-Type` from the document's `sourceType`
  (currently hardcoded `application/pdf`).

### 4.4 `apps/api/src/modules/projects/limits.ts` — validation (§4.5/§4.6 amendment)
- `loadImageMeta(bytes): {width,height,mime}` — reject non-PNG/JPEG, enforce `maxAssetBytes`.
- `checkObjectsValid(objects, pageCount, assetIds)` — every `object.page` indexes `pages[]` (mirrors
  `checkAnnotationPageBinding`) and every `image.asset.assetId` references an asset linked to the project
  (mirrors `checkPageRefsValid`). Wire into the save/create paths alongside the annotation checks.

### 4.5 `packages/pdf-engine` — export (§1 amendment)
`ExportPdfInput` gains `objects: DocObject[]` and `assets: AssetSource` (a `get(assetId) → {bytes,mime}`
resolver, client-cached). Draw order per page: **PDF content → image objects (below) → annotations →**
(WS3 redaction bakes last / destroys). Image objects embed via `embedPng`/`embedJpg` (reusing the
existing `pngCache`) and `page.drawImage(img,{x,y,width,height,rotate:degrees(r),opacity})`.

### 4.6 `packages/pdf-engine/src/pageSequence.ts` — **required remap**
Page-sequence ops already remap `annotation.page`. They must **equally remap `object.page`** (and drop
objects whose page is deleted). Same atomic pass; add tests. Missing this silently corrupts placements.

---

## 5. Engine / API / Web work breakdown

**Engine**
- `wrapImageAsPdf(bytes, mime): Uint8Array` — pure pdf-lib; page = image dims (px→pt at 72 dpi default).
- `DocSourceRegistry` — `load()` gains a `sourceType` param; image sources wrap-then-`getDocument`.
  Stored export bytes for an image doc = the wrapped PDF (so `asDocumentRegistry()`/export stay uniform);
  keep original bytes reachable for image-target export/WS3.
- `objectGeometry.ts` — bounds↔handles math, min-size clamp, aspect-lock resize, rotation-aware hit box.
- `objectHitTest.ts` — topmost object at a point (paint order).
- Command-model generalization (§2c) or `ObjectOps`.
- Export: image-object drawing + `AssetSource` plumbing.

**API**
- Migration + `project_assets` repo methods; the two endpoints; `loadImageMeta`; content-type by
  `sourceType`; `checkObjectsValid`; asset referential + limit checks.

**Web**
- Import: file picker accepts `application/pdf,image/png,image/jpeg`; image → create image-source project.
- Insert-Image tool (WS1 owns exact toolbar placement/icon/tooltip): upload asset → default-centered
  `ImageObject` → select.
- `ObjectLayer` (canvas over the PDF raster, under annotations): render images, selection box, 8 resize
  handles + rotate handle; drag/resize/rotate → `modify` commands (throttled, single undo per gesture).
- Export dialog: for image-origin docs, add "Export as PNG/JPEG" alongside PDF.

---

## 6. Testing strategy (TDD-heavy repo — pure helpers first)

- `wrapImageAsPdf` — Node test: feed a fixture PNG/JPEG → assert a 1-page PDF with an image XObject and
  a page box equal to the image dims. Round-trips through `PDFDocument.load`.
- `loadImageMeta` — magic-byte accept/reject matrix (PNG, JPEG, PDF-as-image, truncated, oversize).
- `objectGeometry`/`objectHitTest` — handle hit zones, min-size clamp, aspect-lock, rotated hit box,
  topmost-wins ordering (all pure, jsdom-free).
- `pageSequence` — extend existing remap tests to assert `object.page` remaps and delete-drops in lockstep
  with annotations.
- Export — Node end-to-end: project with one image object → `exportPdf` → reload with pdf-lib → assert an
  image XObject exists on the right page at the expected rectangle (± rounding).
- API — upload asset (happy + oversize 403 `LIMIT_EXCEEDED` + non-image 400), asset content type/ETag,
  save with a dangling `assetId` → `VALIDATION`, image-document create path (`sourceType`, pageCount 1).
- Save-payload — object-heavy project stays under `maxSavePayloadBytes` because bytes are assets, not inline.

---

## 7. Staged build plan (each stage ships green)

1. **Shared contracts** — `objects.ts` (union scaffold + `ImageObject`), `ProjectPayload.objects` default
   `[]`, `sourceType` default `'pdf'`, `AssetRefDTO`, `PlanLimits` capability fields. Pure additive; all
   existing tests stay green.
2. **Server assets + image documents** — migration, endpoints, `loadImageMeta`, content-type-by-type,
   `checkObjectsValid`, limit/referential checks + `pageSequence` object remap (engine helper it calls).
3. **Engine** — `wrapImageAsPdf`, `DocSourceRegistry` image load, object geometry/hit-test, undo
   generalization, export of image objects.
4. **Web — image documents** — import an image file → open/annotate/export (proves the wrap path).
5. **Web — image insertion** — Insert-Image tool + `ObjectLayer` move/resize/rotate + image-target export.

Stages 4–5 depend on WS1 toolbar/undo hooks landing (or stub them); otherwise independent.

---

## 8. Risks & open questions

- **Unified undo (Ctrl+Z)** across annotations + objects + (WS4) text — recommend generalizing the command
  timeline; must be decided *with* WS4 since both add object kinds. **Cross-workstream dependency.**
- **Asset garbage collection** — deleting an object (or undo/redo churn) orphans assets. Proposal: GC on
  save (delete project assets referenced by no `objects[]` entry) — but that breaks redo across a save.
  Safer: reference-count + sweep only assets older than the current revision. **Open.**
- **Image px→PDF-point mapping** — default 72 dpi (1px=1pt); honor embedded JPEG/PNG DPI metadata? Affects
  physical size of opened images. Proposed: default 72 dpi, expose a "fit to Letter/A4" option. **Open.**
- **Rotation origin** at export — pdf-lib `drawImage(rotate)` rotates about the lower-left; the editor
  rotates about the object center. Needs a translate-compensated transform + a golden test. 
- **Large images** — wrap/render memory. Downsample-on-wrap above a max dimension; cap `maxAssetBytes`.
- **WS3 hand-off** — redaction over/under an inserted image and image compression consume
  `processedAssetId`; draw/bake order is fixed here (objects below annotations, redaction bakes last).
- **WS4 hand-off** — `text` slots into `DocObjectSchema` exactly like `image`; shares `objects[]`,
  the undo timeline, `pageSequence` remap, and `checkObjectsValid`.
