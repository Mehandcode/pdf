# WS3 — Image editing (compress · blur · true redaction) + Compress PDF

**Status:** Design (architecture only). **Date:** 2026-07-06. **Author model:** Opus (Fable budget exhausted).
**Conforms to:** `docs/architecture/00-foundation.md`, `01-frontend-pdf-engine.md`, `02-export-compare.md`.
**Sibling specs (parallel):** WS1 recent-files-and-ux-polish · WS2 image-documents-and-insertion · WS4 ocr-editable-text.

---

## 1. Summary & scope

Add four legal-grade capabilities, all **client-side** (foundation §2 client-first, server-untrusting):

1. **Image compression** — re-encode opened image documents (WS2) and inserted image objects (WS2) with quality + max-resolution controls and a before/after size readout.
2. **Blur** — soft, honestly-labelled visual obscuring of chosen rectangular regions. **Explicitly NOT safe redaction** (underlying content survives); surfaced with that warning.
3. **True redaction** — irreversibly destroys everything under a region on export (source text/vector/images **and** our own overlaid text (WS4)/annotations/image objects). Nothing recoverable in the exported bytes.
4. **Compress PDF** — a top-level action that meaningfully shrinks a PDF while preserving legal readability, in two honest modes (tidy / aggressive-rasterize).

**In scope:** the `blur` + `redaction` object variants, the image-compression engine helper, the redaction/blur export bake, the Compress-PDF engine + UI + metering.

**Out of scope (owned by siblings):** the `objects?: DocObject[]` union scaffold and the `image`/`text` variants (WS2/WS4); the `image` object's own geometry/move/resize (WS2); image-as-document loading (WS2). This spec **defines only** `blur`, `redaction`, and the additive `compression` field on the image object, plus the export/metering changes.

**Locked product decisions (given):** provide **both** true redaction (destroys) and soft blur (honest overlay). Professional-restraint UX. Legal correctness of redaction is the top priority — **fidelity is sacrificed for safety** where they conflict.

---

## 2. Approaches & recommendation

### 2a. True redaction — how to guarantee destruction

The export pipeline (`exportPdf.ts`) `copyPages()` copies each source page's content stream **verbatim** (text operators, image XObjects, fonts all intact) and then *draws overlays on top*. **A drawn opaque rectangle hides nothing** — `getTextContent()` and a raw byte-grep both still recover the text beneath it. So redaction cannot be an overlay.

| Option | How | Safety | Fidelity | Verdict |
|---|---|---|---|---|
| **A. Overlay box** | draw filled rect over region | ❌ text/image fully recoverable | ✅ vector preserved | **Reject** — this is the trap we must avoid |
| **B. Content-stream surgery** | parse page ops, drop Tj/TJ glyphs + image XObjects intersecting region, re-emit | ✅ if perfect | ✅ vector elsewhere preserved | **Reject as default** — glyph-position tracking via the text matrix is complex + error-prone; wrong = leak. Unsafe to trust in a legal tool. Note as a possible future "high-fidelity" mode. |
| **C. Rasterize the composed page, overwrite pixels** ⭐ | render the FINAL composed page (source + our overlays) to a high-DPI bitmap, paint solid over redaction rects **in the pixel buffer**, rebuild the page as a single flat image | ✅ guaranteed — no text objects, no fonts, redaction pixels physically overwritten | ⚠️ whole redacted page loses selectable text | **Recommend** |

**Recommendation: Option C**, applied **only to pages that contain ≥1 redaction region** (all other pages keep the existing pure-vector path and stay fully selectable). Rationale: it is *provably* safe (the exported page is a flat raster; there is no glyph, font, or image object left to recover, and the masked pixels are overwritten before encoding), it destroys *all* content types uniformly (native text, WS4 real text, image objects, vector marks), and it is simple enough to verify with an automated safety test (§6). The cost — a redacted page becomes image-only — is the correct legal trade-off and matches how redaction tools behave in practice.

**Compose-then-rasterize ordering** (critical): redaction must destroy our *own* overlays too (e.g. a WS4 text object or an inserted image under the mark). So rasterization happens on the **fully composed output page**, not the bare source:
1. Build the output page exactly as today (copy source, draw all annotations + non-redaction objects).
2. For each page with redactions: serialize the current output doc, load it with pdf.js, render that page to an OffscreenCanvas at export DPI (default 200, configurable 150–300).
3. Paint each redaction rect as solid fill (region color, default `#000000`) directly into the `ImageData` — the pure, unit-tested destruction step.
4. Encode the canvas → JPEG/PNG, embed as a new full-page image, and **replace** the vector page with a fresh single-image page of the same size/rotation.
5. Drop any PDF `Annot` objects (comments/links) whose `Rect` intersects a redaction region (they'd otherwise survive as separate objects).

### 2b. Blur — deliberately the opposite

Blur is the cheap, *non-destructive* sibling. Render the region via pdf.js, apply a box blur (pure helper), draw the blurred bitmap back as an **image overlay** on the still-vector page. The underlying content intentionally survives — which is *why* it is labelled "blur (not redaction)". No page-flattening; only the covered region is touched. This keeps blur cheap and preserves the page's selectable text, and the honest labelling (§4/§5) prevents misuse.

### 2c. Compress PDF

| Mode | Technique | Reduction | Text kept? |
|---|---|---|---|
| **Tidy (lossless)** | `PDFDocument.save({ useObjectStreams:true })` + strip metadata/`Producer` bloat + drop unused objects | modest (often 5–25%, mostly on un-optimized/born-digital PDFs) | ✅ yes |
| **Aggressive (rasterize)** ⭐ for scans | render each page via pdf.js at chosen DPI → JPEG(quality) → rebuild PDF with `embedJpg` | large (often 60–90% on scanned/image-heavy PDFs) | ❌ becomes image-only |

pdf-lib **cannot** generically extract-and-downsample the images already embedded in an arbitrary PDF, so "re-embed downsampled images while keeping vector text" is not realistically achievable with our stack — I'm not speccing it (honesty per foundation's "explicit amendments, not silent drift"). **Recommendation:** ship both modes with a clear UI: Tidy is safe/default; Aggressive shows DPI + quality sliders, a live estimated-size readout, and a **"text will no longer be selectable"** warning. Aggressive reuses the exact rasterize-and-rebuild machinery from redaction Option C.

---

## 3. Architecture & data flow

```
packages/shared/src/objects.ts   (NEW file, owned jointly; WS3 contributes blur+redaction variants)
   DocObjectSchema = discriminatedUnion('type', [ image(WS2), text(WS4), blur(WS3), redaction(WS3) ])
   ProjectPayloadSchema.objects?: DocObject[]  (additive, default [])

packages/pdf-engine/src/
   imageCodec.ts     (NEW)  reencodeImage(), estimateEncodedSize()      — canvas re-encode
   pixelOps.ts       (NEW)  applyRedactionFill(ImageDataLike, rectsPx, hex)  — PURE, unit-tested
                            boxBlur(ImageDataLike, radiusPx)                  — PURE, unit-tested
   rasterizePage.ts  (NEW)  renderComposedPageToCanvas() (pdf.js/OffscreenCanvas, browser-only,
                            mirrors rasterCompare.renderToImageData)
   exportPdf.ts      (EDIT) accept objects[]; draw blur overlays; post-pass rasterize+swap redacted
                            pages; skip intersecting Annots; reuse for aggressive compress
   compressPdf.ts    (NEW)  compressPdf(bytes|registry, mode, opts) -> Blob  (tidy | aggressive)

apps/web/src/
   features/edit/ImageCompressPanel.tsx   controls + before/after readout
   features/edit/CompressPdfDialog.tsx    mode toggle, DPI/quality, size estimate, warnings
   features/annotate/AnnotateToolbar.tsx  (EDIT) add 'blur' + 'redaction' interaction tools
   features/annotate/AnnotationLayer.tsx  (EDIT) draw blur/redaction region previews + handles
   stores/viewer.ts   (EDIT) ActiveTool gains 'blur' | 'redaction' (web-only; NOT shared ToolId)
   stores/objects.ts  (NEW, or fold into project store) region create/move/resize + undo snapshot
   api/client.ts      export/compress paths call consume() first when metered

apps/api/src/modules/entitlements/   (EDIT) ConsumeMetric gains 'compress'; PLAN_LIMITS gains caps
```

**Tool model note (reconciliation):** the shared `ToolIdSchema` (bound to `AnnotationSchema.tool`) stays **pinned**. `blur`/`redaction`/`image`(WS2)/`text`(WS4) are **not** annotations — they are `DocObject`s. Their toolbar affordances live in the **web-only** `ActiveTool` union (which already extends `ToolId` with `'select' | 'eraser'`), so no change to the canonical annotation contract. The only annotation-level addition anywhere is WS1's `'highlight'` ToolId.

**Coordinate convention (§5.2.1):** all region `bounds` are stored in **PDF points, origin bottom-left**, never rotated. Conversion to canvas px for preview/rasterization happens only via `coords.ts` (and the pdf.js viewport scale), exactly like the existing layers.

---

## 4. Contract changes (additive amendments to foundation §5.2)

New shared module `packages/shared/src/objects.ts` (the union scaffold is co-owned; WS3 owns the two variants below and the `compression` field shape):

```ts
// Shared base — id + page index (into pages[], remapped by pageSequence like annotation.page)
const DocObjectBaseSchema = z.object({ id: z.string().uuid(), page: z.number().int().min(0) });

// WS3 — soft blur (NON-destructive, honest)
export const BlurRegionSchema = DocObjectBaseSchema.extend({
  type: z.literal('blur'),
  bounds: RectPtsSchema,               // PDF points, lower-left origin
  radiusPt: z.number().positive().max(72),
});

// WS3 — TRUE redaction (destroys underlying content on export)
export const RedactionRegionSchema = DocObjectBaseSchema.extend({
  type: z.literal('redaction'),
  bounds: RectPtsSchema,
  fill: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#000000'),
  label: z.string().max(60).optional(),   // optional exemption code overprinted on the mark
});

// WS3 — additive field CONSUMED BY the WS2 image object (shape defined here):
export const ImageCompressionSchema = z.object({
  format: z.enum(['jpeg', 'webp']),
  quality: z.number().min(0.1).max(1),
  maxDim: z.number().int().positive().optional(),  // longest-edge cap in px
});
// WS2's ImageObjectSchema gains:  compression: ImageCompressionSchema.optional()
```

`ProjectPayloadSchema` (additive, backward-compatible; §4.5): `objects: z.array(DocObjectSchema).default([])`.

**Entitlements (§4.2 / §6.6 / §7.3):**
- `ConsumeMetric` (api `entitlements/service.ts`) gains `'compress'`; `PLAN_LIMITS[plan].compressionsPerMonth: number` added (free: small cap e.g. 3; premium: high/Infinity). `consume(db, userId, 'compress')` runs **before** an aggressive Compress-PDF or aggressive image re-encode, atomic `ON CONFLICT` counter as export/comparison do. `EntitlementsDTO` echoes `compressionsThisPeriod` / `compressionsPerMonth`.
- **Blur & redaction** are premium *tools*, not metered counts. Gate via a new additive `PLAN_LIMITS[plan].premiumFeatures: ('redaction'|'blur'|'image'|'ocr')[]` (the object-tool analogue of `allowedTools`). Exact enum is reconciled with WS2/WS4; WS3 requires `'redaction'` and `'blur'` present. UI gating is advisory; server re-checks on save/consume (client-untrusting).
- API upload/save: `objects[]` counts toward `checkSavePayloadBytes` (limits.ts) — no new endpoint. Redaction/blur carry no bitmap payload (they reference page regions), so they're cheap; only WS2 image objects carry bytes.

**No migration needed** beyond WS2's (the payload is JSON in the existing `projects` row); `schemaVersion` stays `1` since all additions are optional/defaulted.

---

## 5. Engine / API / Web breakdown

**Engine (pure, Node-testable):**
- `pixelOps.applyRedactionFill(img, rectsPx, hex)` — overwrite pixels in-region; returns mutated `ImageDataLike`. Pure.
- `pixelOps.boxBlur(img, radiusPx)` — separable box blur (2–3 passes ≈ gaussian); yields per row-block via `yield.ts`. Pure.
- `imageCodec.reencodeImage(bytes, opts)` / `estimateEncodedSize()` — canvas encode (browser; pure size-math split out for tests).
- `rasterizePage.renderComposedPageToCanvas(doc, pageIndex, dpi)` — browser-only (OffscreenCanvas + pdf.js), mirrors `rasterCompare.renderToImageData`.
- `exportPdf` edits: (a) draw `blur` overlays (render region → `boxBlur` → `embedPng` → `drawImage`); (b) **redaction post-pass** — for each page with redactions, render composed page, `applyRedactionFill`, embed as full-page image, swap page, drop intersecting `Annot`s; (c) overprint optional `label` text on the mark. Add `ExportProgress.phase` values `'bake-blur' | 'bake-redaction'`.
- `compressPdf(input, mode, opts)` — Tidy: reload + `save({useObjectStreams:true})` + strip metadata; Aggressive: per-page `renderComposedPageToCanvas` → `embedJpg` → rebuild. Reports progress + final bytes.

**API:** additive `ConsumeMetric 'compress'`, `PLAN_LIMITS` fields, `premiumFeatures`, DTO echo. No new routes. Server re-validates `objects[]` on save and re-checks premium feature access.

**Web:** two panels (image compress, compress-PDF dialog), two new `ActiveTool`s with drag-to-create + move/resize handles reusing existing selection geometry, region rendering in `AnnotationLayer`, undo via the organizer-style snapshot (regions are objects, not per-page annotation commands — note this to the undo owner). Redaction UI: solid mark + a persistent **"Redaction is permanent and applied on export"** hint; Blur UI: **"Blur is cosmetic — not secure redaction"** warning. Tooltips (WS1 convention) on every new control.

---

## 6. Testing strategy (TDD-heavy repo)

**Pure unit tests:**
- `pixelOps.applyRedactionFill` — every pixel inside rect equals fill; pixels outside untouched; rotated/edge rects clamp correctly.
- `pixelOps.boxBlur` — known small input → expected averaged output; radius 0 = identity; separability.
- `imageCodec.estimateEncodedSize` / quality→size monotonicity on a fixture.
- `compressPdf` Tidy — output re-parses, page count identical, size ≤ input, metadata stripped.

**★ Redaction-safety test (the load-bearing one) — `exportPdf.redaction.test.ts`:**
1. Build a source PDF with known text `"PRIVILEGED-4213"` at a known rect (pdf-lib `drawText`).
2. Add a `redaction` region covering that rect; run `exportPdf`.
3. Re-open the exported bytes and assert **all three**:
   - pdf.js `getTextContent()` for that page contains **no** text items (page is now a flat raster) → `"PRIVILEGED-4213"` unrecoverable.
   - Raw byte-grep of the serialized PDF does **not** contain the ASCII/UTF-16 bytes of `"PRIVILEGED-4213"` (catches uncompressed-stream leaks).
   - The redacted page dict has no `/Font` resource and its `/XObject` is a single image.
4. Control: a page **without** redaction still returns its text via `getTextContent()` (proves we only flatten redacted pages).
5. Redaction over a WS4 text object and over an image object → same three assertions (destroys our own overlays too).

**Explicit non-guarantee test for blur:** assert that after a `blur` bake the underlying text **is still** recoverable (documents, in code, that blur is not redaction — prevents anyone "upgrading" blur into a false redaction).

---

## 7. Staged build plan (each stage green)

1. **Schema scaffold** (with WS2/WS4): `objects.ts` union + `ProjectPayload.objects` + server save-validation. Green.
2. **Pure pixel ops**: `applyRedactionFill` + `boxBlur` + tests. Green, no UI.
3. **Blur end-to-end**: tool → region → preview → export bake + blur non-guarantee test.
4. **Redaction end-to-end**: tool → region → compose-rasterize post-pass → **redaction-safety test**. Ship behind premium gate.
5. **Image compression**: `imageCodec` + `ImageCompressPanel` + `compression` field on WS2 image object.
6. **Compress PDF — Tidy**: `compressPdf` tidy mode + dialog. Free.
7. **Compress PDF — Aggressive** + metering: reuse rasterize path; add `'compress'` ConsumeMetric + `consume()` gate + entitlement echo.

---

## 8. Risks & open questions

- **Redaction is destructive & final** — a redacted page can't later be un-redacted or re-flowed. UX must make "applied on export" unmistakable and (recommend) require a confirm step. Consider retaining the pre-redaction project state server-side under existing revision retention (§7.1) so the *editable* original isn't lost, while the *exported* file is clean. **Open:** confirm this doesn't itself create a leak vector (revisions are access-controlled to the owner — acceptable).
- **Rasterization DPI vs size/readability** — 200 DPI is the recommended default; expose 150–300. Large pages at 300 DPI can be memory-heavy; use `yield.ts` + process page-by-page, release canvases.
- **`exportPdf` gains a browser dependency** for redaction/blur/aggressive-compress pages (pdf.js render). Keep the pure-vector path for pages without regions so the existing Node-testable export stays intact; isolate the browser-only rasterize step behind `rasterizePage.ts`.
- **Cross-workstream:** depends on WS2 for the `objects` union scaffold + `image` variant (define `compression` there); interacts with WS4 — a redaction over real/OCR text must destroy it (Option C does, by flattening). Undo ownership for region objects must be agreed with WS1/WS2 (snapshot-based, not the per-page annotation command stack).
- **Entitlement model for object-tools** (`premiumFeatures`) is proposed here but must be reconciled into one enum across WS2/WS3/WS4 rather than three overlapping additions.
