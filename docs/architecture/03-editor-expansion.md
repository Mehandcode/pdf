# 03 — Editor Expansion: Objects, Redaction, Compression, OCR/Text (CANONICAL amendment)

**Status:** CANONICAL amendment to `00-foundation.md`. **Date:** 2026-07-08. **Author:** Fable 5 (architecture only).
**Supersedes** the open items in `docs/superpowers/specs/2026-07-06-00-overview-and-reconciliation.md` — the
four WS specs remain the detailed rationale; where this file and a spec disagree, **this file governs**.
Read `00-foundation.md` first; this document only records what the expansion adds or resolves.

---

## 1. Where the build stands (fully shipped as of 2026-07-10; table below was the f8d4a10 planning snapshot)

| Workstream | Scope | Status |
|---|---|---|
| WS1 | Recent Files + UX polish (Highlight preset, sidebar type-filter, Find, tooltips) | ✅ shipped |
| WS2 | `objects[]` model, `project_assets`, image insertion, image-as-document | ✅ shipped |
| WS3 | blur/redaction/compression (image + whole-PDF, tidy + aggressive) | ✅ shipped |
| WS4 | manual text objects + OCR (text editing UI, real-text export, metered Tesseract runs) | ✅ shipped |

Shipped and load-bearing (do not re-design): `packages/shared/src/objects.ts` (union:
`image | blur | redaction`, `ImageCompressionSchema`), `pixelOps.ts` (`applyRedactionFill`,
`boxBlur` — pure, tested), `compressPdf.ts` (tidy mode), `rasterizePage.ts` (browser render/encode +
pure `cropImageData`), `objectGeometry`/`objectHitTest`, `useObjectsStore` (snapshot undo),
`ObjectLayer.tsx` (image move/resize), `project_assets` + assets API, `pageSequence` object remap,
`exportPdf` `objects`/`assets` inputs with `drawImageObject`.

## 2. Resolved decisions (previously open)

1. **Object undo is snapshot-based, in `useObjectsStore`** (`apps/web/src/stores/objects.ts`),
   for **all** object variants. The WS4 proposal of a command-based `ObjectOps` engine class is
   **rejected** — WS2 shipped the snapshot store, it already gives one Undo surface, and a text
   edit commits as a single `update()` (= one undo step), which is all the command model bought us.
   Do not create `packages/pdf-engine/src/objectOps.ts`.
2. **`TextObjectSchema` uses `bounds: RectPtsSchema`**, not `rect` as drafted in the WS4 spec —
   every `DocObject` variant shares the `bounds` name so `ObjectPatch`, hit-testing, and the
   selection affordances stay uniform. (Amendment to WS4 §4.1.)
3. **Export rasterization is injectable.** `exportPdf` gains an optional
   `rasterize?: PageRasterizer` (§4.3). The browser passes `renderPdfPageToImageData` from
   `rasterizePage.ts`; Node tests inject a synthetic rasterizer. The redaction-safety test's
   guarantees (no text items, no source bytes, no `/Font`) are properties of the **page swap**,
   not of pixel fidelity, so a fake rasterizer proves them honestly; real-pixel rendering is
   covered by Playwright e2e, mirroring the `rasterCompare` precedent.
4. **Entitlements shape** (one consolidated additive change, §4.1):
   `ConsumeMetric = 'export' | 'comparison' | 'compress' | 'ocr'`; `consume()` gains a bounded
   `count` (OCR meters per page); `PLAN_LIMITS` gains `compressionsPerMonth` (free 3, premium -1),
   `ocrPagesPerMonth` (free 10, premium -1), and `premiumFeatures: PremiumFeature[]` with
   `PremiumFeature = 'blur' | 'redaction'` (free `[]`, premium both). Image and manual-text tools
   are free-plan features (they drive conversion by exercising save/export limits); OCR is gated
   by its meter alone; aggressive compression by its meter alone. Tidy compression is free and
   unmetered (it is cheap and honest). AMENDMENT (2026-07, product decision): Tidy compression is
   free to RUN, but downloading its output is metered as an export — the tidy output is a full
   composed export of the project, so an unmetered download would bypass the export meter.
5. **Highlight stays a rect-preset**; **redaction flattens the whole page** (Option C);
   **blur is honestly non-secure** — all as reconciled in the overview spec. Confirmed, closed.

## 3. Object model (recap + WS4 addition)

`ProjectPayloadSchema.objects: DocObject[]` (defaulted `[]`, additive; `schemaVersion` stays 1).
All variants: `{ id: uuid, page: int /* index into pages[] */, bounds: RectPts /* PDF points, lower-left, never rotated */ }`.
`pageSequence.ts` remaps `object.page` in every page op exactly like `annotation.page` (shipped).

```
DocObjectSchema = z.discriminatedUnion('type', [
  ImageObjectSchema,      // WS2 shipped — { asset:{assetId,sha256,mime,...}, rotation, opacity, processedAssetId?, compression? }
  BlurRegionSchema,       // WS3 shipped — { bounds, radiusPt }
  RedactionRegionSchema,  // WS3 shipped — { bounds, fill:#rrggbb='#000000', label? }
  TextObjectSchema,       // WS4 NEW — see below
])
```

`TextObjectSchema` (per WS4 §4.1, amended to `bounds`):
`{ type:'text', id, page, bounds, content: string.max(20_000), fontFamily: 'sans'|'serif'|'mono',
fontSize: 1..1600 pt, bold=false, italic=false, color: #rrggbb, align: 'left'|'center'|'right'='left',
lineHeight: 0.8..4=1.2, opacity: 0..1=1, source: 'ocr'|'manual', confidence?: 0..1 }`.

`ObjectPatch` (`stores/objects.ts`) extends additively with the editable text/region fields
(`content`, `fontFamily`, `fontSize`, `bold`, `italic`, `color`, `align`, `lineHeight`, `radiusPt`,
`fill`, `label`). Server-side `checkObjectsValid` already validates page indices/asset refs; it
needs no change for text/regions beyond what the Zod union enforces (objects count toward
`maxSavePayloadBytes`, which caps OCR bloat; line-level OCR grouping keeps counts sane).

## 4. Contracts to add (all additive)

### 4.1 `@pdfsuite/shared` + `@pdfsuite/api` — entitlements
- `PremiumFeatureSchema = z.enum(['blur','redaction'])`; `PlanLimits.premiumFeatures: PremiumFeature[]`;
  `FEATURE_PLAN_MAP` derived like `TOOL_PLAN_MAP`. `PlanLimits.compressionsPerMonth`,
  `PlanLimits.ocrPagesPerMonth` (`-1` = unlimited). `EntitlementsDTO.limits` echoes all three;
  `EntitlementsDTO.usage` gains `compressionsThisPeriod`, `ocrPagesThisPeriod`.
- api `ConsumeMetric += 'compress' | 'ocr'`; `consume(db, userId, metric, count = 1)` — atomic
  `ON CONFLICT` increment **by `count`**, cap checked against the incremented value (same
  transaction/statement as today). `POST /api/entitlements/consume` body gains
  `count?: int 1..500` (only meaningful for `ocr`; others ignore/reject >1). Free-cap breach →
  `LIMIT_EXCEEDED` (or `PLAN_REQUIRED` where the feature is plan-gated), unchanged envelope.
- Server re-checks `premiumFeatures` on save: a free-plan save whose payload contains
  `blur`/`redaction` objects → 402 `PLAN_REQUIRED` (client gating stays advisory).

### 4.2 `@pdfsuite/pdf-engine` — new/edited modules
```
fontMap.ts       (NEW, pure)  resolveFont(family, bold, italic) -> StandardFonts key. Standard-14 only
                              (sans→Helvetica[-Bold|-Oblique|-BoldOblique], serif→Times…, mono→Courier…).
                              Embedded custom fonts via fontkit are a later additive concern — NOT in scope.
exportText.ts    (NEW)        drawTextObject(page, obj, fontCtx): baseline = bounds.y + descent; '\n' split;
                              advance fontSize*lineHeight; align via widthOfTextAtSize; hex→rgb reuse.
textSourceDetect.ts (NEW, pure) classifyPage(items, pageAreaPt): 'born-digital' | 'scanned'
                              (coverage + word-count heuristic over PositionedItem[]).
ocrGeometry.ts   (NEW, pure)  wordBoxToPdfRect(boxPx, renderScale, pageHeightPt); estimateFontSize(boxHpx, scale);
                              groupWordsIntoLines(words) -> line clusters (reuse exportDocx line-cluster idea).
ocr.ts           (NEW)        runOcr(imageLike, {createWorker, onProgress, signal}) -> OcrWord[].
                              Tesseract is INJECTED (worker factory param) — engine stays Node-testable.
imageCodec.ts    (NEW)        reencodeImage(bytes, {format,quality,maxDim}) (browser canvas);
                              fitWithinMaxDim(w,h,maxDim) pure + tested.
compressPdf.ts   (EDIT)       + compressPdfAggressive(bytes, {dpi, quality, rasterize, onProgress, signal}):
                              per-page rasterize -> embedJpg -> rebuild same-size pages. Reports byte sizes.
exportPdf.ts     (EDIT)       see §4.3.
rasterizePage.ts (shipped)    browser PageRasterizer impl + PNG/JPEG encode + pure cropImageData.
```

### 4.3 `exportPdf` pipeline (the one structural edit)
```
export type PageRasterizer = (pdfBytes: Uint8Array, pageIndex: number, dpi: number) => Promise<RenderedPage>;
ExportPdfInput += { rasterize?: PageRasterizer; redactionDpi?: number /* default 200, 150–300 */ }
ExportProgress.phase += 'draw-objects' | 'bake-blur' | 'bake-redaction'
```
Pipeline order per output page: copy source page → `draw-objects` **images, then text** (content
under marks) → `draw-annotations` (unchanged) → then two bake passes over the whole document:
1. **`bake-blur`** — for each page with blur regions: serialize current doc → `rasterize(bytes, page, dpi)`
   → `cropImageData(region)` → `boxBlur(radiusPt·dpi/72)` → encode PNG → `embedPng` → `drawImage`
   over the region. Page stays vector; underlying text intentionally survives.
2. **`bake-redaction`** — for each page with redaction regions: serialize current doc (blur
   overlays included) → `rasterize` full page → `applyRedactionFill(img, rectsPx, fill)` →
   optional `label` overprint → encode → embed as full-page image → **replace** the page with a
   fresh single-image page of identical size/rotation → remove that page's `Annots`. Only
   redacted pages flatten; all others keep the pure-vector path (export without `rasterize`
   remains valid iff no blur/redaction objects are in scope — else `ExportError('RASTERIZER_REQUIRED')`).

### 4.4 `@pdfsuite/web`
- `ActiveTool += 'blur' | 'redaction' | 'text'` (web-only; shared `ToolIdSchema` stays pinned).
- `ObjectLayer.tsx` generalizes from image-only to all object variants: drag-to-create for
  blur/redaction (marching-ants preview; blur shows CSS `backdrop-filter: blur()` approximation,
  redaction solid fill + optional label), move/resize via the existing handle affordances,
  Delete key removal. Persistent honesty copy: redaction — “Redaction is permanent and applied on
  export”; blur — “Blur is cosmetic — not secure redaction”. Premium-lock blur/redaction via
  `premiumFeatures` (advisory; server re-checks).
- `features/text/`: `EditLayer` (4th page layer, `pointer-events` only when the text tool is
  active), `TextBox` (one `contenteditable` per text object; blur/Esc commits ONE store `update`),
  `TextPropertiesPanel` (family/size/color/align/bold/italic). User-facing labels say **“OCR”**
  (“Add OCR text”, “Edit OCR”) per WS4 terminology note.
- `features/edit/`: `ImageCompressPanel` (quality/maxDim + before/after bytes; writes
  `compression` + `processedAssetId` via re-encode → asset upload), `CompressPdfDialog`
  (Tidy default; Aggressive shows DPI/quality + “text will no longer be selectable” warning +
  `consume('compress')` gate before running).
- OCR wiring in `main.tsx`/lazy module: `tesseract.js` with `workerPath`/`corePath`/`langPath`
  from Vite `?url` imports (no CDN — mirrors `configureWorker`); `eng` only; lazy-loaded on first
  OCR run. `useOcr`: consume `('ocr', pageCount)` → `textSourceDetect` → born-digital pages
  import positioned text directly as text objects (free, no Tesseract) → scanned pages rasterize
  at 200 DPI → `runOcr` → `ocrGeometry` → line-level text objects tagged `source:'ocr'` +
  `confidence` (low-confidence = subtle underline hint).
- `ExportDialog`/compare paths pass `rasterize: renderPdfPageToImageData` when objects include
  blur/redaction.

## 5. Testing strategy (delta)

Follow repo TDD norms; pure helpers get Node unit tests, browser-only paths get Playwright e2e.
- **★ Redaction-safety test** (`exportPdf.redaction.test.ts`, fake rasterizer): exported bytes →
  (a) pdf.js `getTextContent()` on the redacted page yields no items; (b) raw byte-grep finds no
  `"PRIVILEGED-4213"`; (c) redacted page has no `/Font` and a single image XObject; (d) control
  page keeps its text; (e) redaction over a text object and an image object destroys both.
- **Blur non-guarantee test**: after a blur bake the underlying text **is still extractable** —
  documents in code that blur ≠ redaction.
- `exportText` round-trip: exported text is real selectable text at the expected position/size
  (via `extractPositionedText`), alignment offsets, multi-line advance.
- `ocrGeometry`/`textSourceDetect`/`fontMap`/`fitWithinMaxDim`: deterministic pure tests.
- `ocr.ts` with a fake worker returning canned words (pipeline test, no real Tesseract in CI).
- api: `compress`/`ocr` metering (count increments, free-cap `LIMIT_EXCEEDED`), free-plan save
  with blur/redaction objects → `PLAN_REQUIRED`, DTO echo.
- `compressPdfAggressive` with fake rasterizer: page count/size preserved, output smaller than a
  text-heavy fixture, reparses cleanly.

## 6. Remaining staged build plan

Each stage lands green (typecheck + full vitest) before the next; implementation by Sonnet.

1. **Entitlements expansion** — shared + api contracts of §4.1, tests.
2. **Region tools UI** — blur/redaction ActiveTools + ObjectLayer generalization + gating (§4.4).
3. **Export bake** — §4.3 engine work + safety tests + ExportDialog rasterizer wiring.
4. **Image compression** — `imageCodec` + `ImageCompressPanel` + processed-asset flow.
5. **Compress PDF dialog** — Tidy UI + `compressPdfAggressive` + `compress` metering.
6. **Text objects (engine)** — `TextObjectSchema` + `fontMap` + `exportText` + export phase.
7. **Text editing (web)** — `EditLayer`/`TextBox`/`TextPropertiesPanel` + text tool.
8. **OCR (engine)** — `textSourceDetect` + `ocrGeometry` + `ocr.ts` (injected worker).
9. **OCR (web + metering)** — Tesseract assets, `useOcr`, run button/progress, born-digital
   fast path, `ocr` consume gate + upsell.
10. **Docs & polish** — CLAUDE.md/README amendments, tooltips sweep, e2e where feasible.

## 7. Invariants that must not drift

- Pinned schemas stay pinned: `AnnotationSchema`, `ToolIdSchema` unchanged; new capabilities are
  `DocObject`s + web-only `ActiveTool`s.
- All stored geometry: PDF points, lower-left origin, never rotated (§5.2.1 of `01-…`).
- Client-first: the server never renders/transforms PDFs; OCR/redaction/compression all run in
  the browser. Server re-derives every entitlement decision; client gating is cosmetic.
- Asset bytes never inline in the save payload — `project_assets` only.
- Metered actions call `POST /api/entitlements/consume` **before** the client engine runs.
- Blur must never silently become redaction; redaction must destroy our own overlays too.
