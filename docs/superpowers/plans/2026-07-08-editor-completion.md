# Editor Completion Plan — WS3 remainder + WS4 (2026-07-08)

Executes `docs/architecture/03-editor-expansion.md` (CANONICAL). Ten sequential tasks; each lands
green (`pnpm run typecheck` + `pnpm run test`) and is committed before the next starts.

## Global constraints (bind every task)

- TypeScript strict, no `any` to paper over errors. TDD: write the failing test first where the
  logic is pure/testable.
- Pinned contracts: `AnnotationSchema` and `ToolIdSchema` must not change. New tools are web-only
  `ActiveTool`s; new content is `DocObject` variants.
- All stored geometry is PDF points, origin lower-left, never rotated. Convert only at the drawing
  surface via `coords.ts` / pdf.js viewport.
- `@pdfsuite/pdf-engine` has NO React and stays Node-unit-testable — browser-only APIs
  (OffscreenCanvas, pdf.js render, Tesseract) are isolated behind injectable params or the
  already-shipped `rasterizePage.ts`.
- The server re-derives every entitlement decision; client gating is advisory only. Metered
  actions call `POST /api/entitlements/consume` BEFORE the client engine runs.
- Asset bytes never go inline in the save payload — `project_assets` only.
- Zod schema exports end in `Schema`; inferred type drops the suffix. Additive fields use
  `.default()`/`.optional()`; `schemaVersion` stays 1.
- Error mapping: `PLAN_REQUIRED` → 402, `LIMIT_EXCEEDED` → 403 (429 for rate limits per existing
  code), oversize save → 413.
- Commit style: conventional commits like the existing history, e.g.
  `feat(ws3): …`. Each task = one commit (or a few logical commits).
- User-facing text-editing/OCR labels say "OCR" ("Add OCR text", "Edit OCR") even though the
  internal model is text objects.

## Task 1 — Entitlements expansion (shared + api)

**Goal:** one consolidated additive entitlements change: new metrics `compress` + `ocr`, new plan
limits, `premiumFeatures`, count-aware consume, server-side premium-feature save check.

**shared (`packages/shared/src/entitlements.ts` + tests):**
- `export const PremiumFeatureSchema = z.enum(['blur', 'redaction'])` + `type PremiumFeature`.
- `PlanLimits` gains: `compressionsPerMonth: number` (free `3`, premium `-1`),
  `ocrPagesPerMonth: number` (free `10`, premium `-1`),
  `premiumFeatures: PremiumFeature[]` (free `[]`, premium `['blur', 'redaction']`).
- `FEATURE_PLAN_MAP: Record<PremiumFeature, PlanId[]>` derived from `PLAN_LIMITS.premiumFeatures`
  exactly like `TOOL_PLAN_MAP`.
- `EntitlementsDTOSchema.limits` gains `compressionsPerMonth`, `ocrPagesPerMonth`,
  `premiumFeatures: z.array(PremiumFeatureSchema)`; `.usage` gains `compressionsThisPeriod`,
  `ocrPagesThisPeriod`.
- If a shared `ConsumeRequest`/consume body schema exists in `shared/api.ts`, extend its `metric`
  enum with `'compress' | 'ocr'` and add `count: z.number().int().min(1).max(500).default(1)`.

**api (`apps/api/src/modules/entitlements/`, projects save path, + tests):**
- `ConsumeMetric = 'export' | 'comparison' | 'compress' | 'ocr'`.
- `consume(db, userId, metric, count = 1)`: atomic `ON CONFLICT` increment BY `count` (same
  single-statement pattern as today); cap = the matching `PLAN_LIMITS` field
  (`compressionsPerMonth` for compress, `ocrPagesPerMonth` for ocr); `-1` = unlimited. The
  consume route accepts `count` (default 1; reject `count > 1` for `export`/`comparison` with
  400 VALIDATION).
- `resolveEntitlements` echoes the new limits + usage numbers (usage read from the same
  `usage_counters` rows, metrics `'compress'`/`'ocr'`).
- Check whether `usage_counters.metric` is DB-constrained to an enum; if yes, add a committed
  additive `.sql` migration via `pnpm run db:generate`; if it is a free string, no migration.
- **Save check:** in the projects save validation (`apps/api/src/modules/projects/`), if the
  payload's `objects[]` contains a `blur` or `redaction` object and the user's plan lacks that
  feature in `premiumFeatures` → 402 `PLAN_REQUIRED`.
- Tests: consume `compress` free-cap 3 then `LIMIT_EXCEEDED`; consume `ocr` with `count` sums
  pages and enforces cap 10; premium unlimited; DTO echoes; free save with a redaction object →
  402; premium save OK. Follow existing patterns in `entitlements`/`projects` tests
  (`makeTestApp()` + `app.inject()`).

## Task 2 — Blur/redaction region tools (web UI)

**Goal:** users on the annotate view can create, move, resize, and delete blur/redaction regions;
premium-gated; honest copy. No export behavior yet (Task 3).

- `apps/web/src/stores/viewer.ts`: `ActiveTool` gains `'blur' | 'redaction'`.
- `AnnotateToolbar.tsx`: two new tool buttons in a "Regions" group, with WS1-style one-sentence
  tooltips. Gate by `entitlements.limits.premiumFeatures` (locked + upsell affordance exactly like
  existing premium `allowedTools` gating). Persistent hint text while the tool is active:
  redaction — "Redaction is permanent and applied on export"; blur — "Blur is cosmetic — not
  secure redaction".
- `ObjectLayer.tsx`: generalize beyond image-only:
  - Render blur regions (semi-transparent frosted look, e.g. `backdrop-filter: blur(...)` with a
    light fill fallback) and redaction regions (solid `fill` color, `label` text centered if set).
  - When the blur/redaction tool is active: drag on empty space creates a region (min size ~6pt,
    normalized bounds); reuse `toPdfPoint`. Creation goes through `useObjectsStore.add` with a
    `crypto.randomUUID()` id, current page index, PDF-point bounds; blur default `radiusPt: 8`;
    redaction default `fill: '#000000'`.
  - Select/move/resize/delete for regions reuse the existing image handle affordances
    (`cornerHandlesPdf`, `resizeBounds`, `translateBounds`, `topmostObjectAt`) — regions have no
    rotation. Delete/Backspace removes the selected object (if not already wired for images, wire
    it for all).
- `stores/objects.ts`: extend `ObjectPatch` additively with `radiusPt?`, `fill?`, `label?` (and
  make `update` keep type-safety without `any`).
- Regions ride the existing save/load/organizer flows automatically (objects[] already persisted;
  `pageSequence` already remaps). Verify with a store-level test, not new plumbing.
- Tests (jsdom, follow `ObjectLayer`/toolbar test patterns): toolbar renders + premium lock;
  drag creates a blur object with normalized PDF bounds; redaction renders label; update patch
  for `radiusPt`/`fill` round-trips through the store.

## Task 3 — Export bake: blur + redaction (engine + web wiring)

**Goal:** exported PDFs bake blur overlays and irreversibly flatten redacted pages. THE
load-bearing legal guarantee — the redaction-safety test is the acceptance bar.

- `packages/pdf-engine/src/exportPdf.ts`:
  - `export type PageRasterizer = (pdfBytes: Uint8Array, pageIndex: number, dpi: number) => Promise<RenderedPage>`
    (`RenderedPage` from `rasterizePage.ts`; re-export both from `index.ts`).
  - `ExportPdfInput += { rasterize?: PageRasterizer; redactionDpi?: number }` (default 200, clamp
    150–300). `ExportProgress.phase += 'draw-objects' | 'bake-blur' | 'bake-redaction'` (if a
    distinct draw-objects phase doesn't already exist, add it; keep existing phases stable).
  - Draw order per page: images → text objects (Task 6 adds text; leave a dispatch point) →
    annotations (existing).
  - After all pages are drawn: **bake-blur** pass — for each output page with ≥1 `blur` object:
    `doc.save()` → `rasterize(bytes, pageIdx, dpi)` → for each blur region convert bounds to px
    (top-left origin, scale dpi/72, flip y using rendered page height) → `cropImageData` →
    `boxBlur(img, round(radiusPt * dpi / 72))` → PNG-encode. PNG encoding of raw RGBA in the
    engine must be dependency-light: implement a tiny pure `encodePng(ImageDataLike)` helper
    (stored uncompressed/`zlib`-store PNG is fine — pdf-lib `embedPng` must accept it; verify in
    the test) OR embed via pdf-lib's raw image API if simpler. Draw the blurred bitmap over the
    region on the still-vector page.
  - Then **bake-redaction** pass — for each output page with ≥1 `redaction` object: serialize
    current doc (blur included) → `rasterize` → map rects to px (same transform) →
    `applyRedactionFill(img, rectsPx, fill)` → optional `label`: draw as text on the REPLACEMENT
    page over the mark center in white, standard font (not into pixels) → encode → embed →
    create a fresh page of identical size + rotation containing only that full-page image →
    replace the original page (`doc.removePage`/`insertPage`) → ensure the new page has no
    `Annots`.
  - If blur/redaction objects are present in the export scope and `rasterize` is undefined →
    `throw new ExportError('RASTERIZER_REQUIRED', …)`.
- Tests (`exportPdf.redaction.test.ts`, fake rasterizer returning a deterministic synthetic
  bitmap sized from the requested dpi):
  1. Source PDF built with pdf-lib containing text `PRIVILEGED-4213` at a known rect; redaction
     covering it; export. Assert: (a) pdf.js `getTextContent()` for that page → zero items;
     (b) exported byte string does not contain `PRIVILEGED-4213` (check both ASCII and the
     hex/UTF-16 forms pdf-lib writes — at minimum assert the literal ASCII and that no `/Font`
     remains on the page); (c) redacted page dict: no `/Font` resource, exactly one image
     XObject; (d) a second, un-redacted page still returns its text via `getTextContent()`.
  2. Redaction covering an inserted image object and (future) text dispatch point → page
     flattens (image object's bytes not required to survive; just assert flatten).
  3. Blur non-guarantee test: page with text + blur region over it → exported page STILL returns
     the text via `getTextContent()` (asserts, permanently, that blur ≠ redaction) and the page
     gained an image overlay.
  4. `RASTERIZER_REQUIRED` thrown when regions exist without `rasterize`.
  5. Unit-test `cropImageData` (missing from the WIP commit) and the bounds→px transform helper.
- Web wiring: `ExportDialog.tsx` passes `rasterize: renderPdfPageToImageData` and threads
  progress for the new phases (reuse existing progress UI). A confirm step before exporting with
  redactions: "N region(s) will be permanently redacted".

## Task 4 — Image compression (engine + web panel)

**Goal:** re-encode an inserted image object (or image-as-document page image) with
quality/max-dimension controls and a before/after size readout; result stored as a processed
asset.

- `packages/pdf-engine/src/imageCodec.ts` (NEW):
  - Pure + tested: `fitWithinMaxDim(w, h, maxDim)` → `{width, height}` preserving aspect (no
    upscale); export from `index.ts`.
  - Browser: `reencodeImage(bytes: Uint8Array, mime, {format:'jpeg'|'webp', quality, maxDim?})`
    → `{bytes, mime, width, height}` via `createImageBitmap` + OffscreenCanvas `convertToBlob`.
- Web `apps/web/src/features/edit/ImageCompressPanel.tsx`: shown when an image object is
  selected (mount near the existing object-selection UI). Quality slider (0.1–1, default 0.8),
  max-dimension select (e.g. none/2048/1024), live before/after byte readout ("128 KB → 34 KB"),
  Apply button: fetch original asset bytes (`projectsApi.getAssetContent`), `reencodeImage`,
  upload as a NEW asset via the existing asset upload API, then `useObjectsStore.update(id,
  { processedAssetId, compression: {format, quality, maxDim?} })`. Revert button clears
  `processedAssetId`/`compression`. Tooltips per WS1.
- `ObjectPatch` gains `compression?` if not already handled. Export already prefers
  `processedAssetId` (verify; it does in `ExportDialog`/`drawImageObject`).
- Tests: `fitWithinMaxDim` unit tests (landscape/portrait/no-op/no-upscale); panel jsdom test
  with mocked `reencodeImage`/api: Apply produces one store update carrying `processedAssetId` +
  `compression`; readout formats bytes.

## Task 5 — Compress PDF (tidy UI + aggressive mode + metering)

**Goal:** top-level "Compress PDF" action with honest Tidy/Aggressive modes; Aggressive is
metered via `consume('compress')`.

- Engine `compressPdf.ts` (EDIT): add
  `compressPdfAggressive(bytes, {dpi = 150, quality = 0.7, rasterize, onProgress, signal})` →
  `Uint8Array`: per page `rasterize` → JPEG encode (browser path uses `imageDataToJpegBytes`;
  in Node tests inject both a fake rasterizer AND pass a `encodeJpeg` injectable — signature
  `encodeJpeg?: (img: ImageDataLike, quality: number) => Promise<Uint8Array>` defaulting to the
  browser impl) → `embedJpg` → new doc with same page sizes/rotations. Cooperative yield via
  `yield.ts` per page; progress `{done, total}`.
- Web `features/edit/CompressPdfDialog.tsx`: entry point near Export (toolbar/menu). Mode toggle:
  Tidy (default, free, "keeps text selectable, modest savings") / Aggressive (DPI 150–300 +
  quality slider, red warning "text will no longer be selectable", estimated + actual output
  size). Run: Tidy → `compressPdfTidy` directly (unmetered); Aggressive → FIRST
  `POST /api/entitlements/consume {metric:'compress'}` (handle `LIMIT_EXCEEDED`/`PLAN_REQUIRED`
  with the standard upsell affordance) → `compressPdfAggressive` with
  `rasterize: renderPdfPageToImageData` → download the result Blob (reuse the export deliver
  helpers). Input bytes: the current project's composed export (call `exportPdf` first to bake
  annotations/objects, then compress that) — one honest pipeline, no drift.
- Entitlements UI: show `compressionsThisPeriod/compressionsPerMonth` where other meters show.
- Tests: engine — aggressive with fake rasterizer + fake jpeg encoder yields a parseable PDF
  with identical page count + sizes and only image content; tidy test already exists. Web —
  dialog jsdom test: aggressive path calls consume BEFORE the engine (mock api asserts order)
  and blocks on `LIMIT_EXCEEDED`.

## Task 6 — Text objects: schema + engine export

**Goal:** the `text` DocObject variant exists and exports as REAL selectable text.

- `packages/shared/src/objects.ts`: `FontFamilySchema = z.enum(['sans','serif','mono'])`;
  `TextObjectSchema` per `docs/architecture/03-editor-expansion.md` §3 — NOTE: geometry field is
  `bounds: RectPtsSchema` (NOT `rect`); fields: `content: z.string().max(20_000)` (may contain
  `\n`), `fontFamily`, `fontSize: z.number().min(1).max(1600)`, `bold`/`italic` default false,
  `color: /^#[0-9a-fA-F]{6}$/`, `align: z.enum(['left','center','right']).default('left')`,
  `lineHeight: z.number().min(0.8).max(4).default(1.2)`, `opacity: z.number().min(0).max(1).default(1)`,
  `source: z.enum(['ocr','manual'])`, `confidence: z.number().min(0).max(1).optional()`.
  Add to `DocObjectSchema` union. Round-trip tests.
- `packages/pdf-engine/src/fontMap.ts` (NEW, pure): `resolveFont(family, bold, italic)` →
  pdf-lib `StandardFonts` enum value (sans→Helvetica variants, serif→TimesRoman variants,
  mono→Courier variants — all 12 combinations tested).
- `packages/pdf-engine/src/exportText.ts` (NEW): `drawTextObject(page, obj, fontCtx)` where
  `fontCtx` caches `doc.embedFont(StandardFonts.X)` per font key. Baseline math: first line
  baseline `y = bounds.y + bounds.height - fontSize + descentAdjust` — derive top-down layout:
  line i baseline = top - ascent - i*fontSize*lineHeight, where top = bounds.y + bounds.height;
  use `font.heightAtSize`/`widthOfTextAtSize` for ascent/align. `align` offsets within
  `bounds.width` (left/center/right). Color via existing `hexToRgb` pattern; `opacity` via the
  existing extGState helper if present, else `opacity` option of `drawText`.
- `exportPdf.ts`: dispatch `text` objects in the draw-objects phase (images first, then text),
  building the fontCtx once per export.
- `objectHitTest`/`objectGeometry`: ensure `text` objects hit-test like other axis-aligned
  bounds (no rotation).
- Tests: `fontMap` exhaustive; `exportText.test.ts` round-trip — export a text object, reopen
  with pdf.js, `extractPositionedText` contains the string, position within ~2pt tolerance of
  expected, center/right alignment offsets correct, `\n` produces two lines advanced by
  `fontSize*lineHeight`; export with mixed image+text objects stays green.

## Task 7 — Text editing UI (EditLayer)

**Goal:** click-to-add and click-to-edit positioned text boxes; single-undo-step commits;
properties panel. User-facing labels say "OCR text".

- `stores/viewer.ts`: `ActiveTool += 'text'`. Toolbar button "Add OCR text" (tooltip: adds
  editable text; free-plan tool, no premium lock).
- `apps/web/src/features/text/EditLayer.tsx` (NEW): 4th absolutely-positioned page layer
  (sibling of the annotation/object layers in the page stack, same sizing props as
  `ObjectLayer`). `pointer-events: none` unless the text tool is active. Renders one `TextBox`
  per text object on the page, positioned/scaled via the same viewport transform `ObjectLayer`
  uses (PDF points → CSS px), font-size scaled by viewport scale, CSS font stacks matching the
  export fonts (sans→Helvetica/Arial, serif→Times, mono→Courier).
- `TextBox.tsx`: `contenteditable` box. Click (text tool) focuses/edits a working copy; commit on
  blur or Esc as ONE `useObjectsStore.update(id, {content, bounds?})`; empty new box on blur →
  `remove` (discard). Drag the box border (not the text area) to move → one `update` with new
  bounds on release. Enter inserts `\n` (multi-line grows the box height by lineHeight).
- Click on empty space with the text tool → create a manual text object at that point (default:
  `fontFamily 'sans'`, `fontSize 14`, `color '#111111'`, bounds sized to a starter box ~160×20pt,
  `source: 'manual'`) and focus it.
- `TextPropertiesPanel.tsx`: family/size/color/bold/italic/align controls for the selected text
  object, each writing one store `update`; shown when a text object is selected (pattern:
  existing per-tool style controls in the toolbar area).
- `ObjectPatch` gains the text fields (may already be done in Task 2 — extend as needed).
- `ExportDialog` already passes `objects` — verify text objects reach export untouched.
- Tests (jsdom): EditLayer positions a box from a fake viewport (px math); typing + blur emits
  exactly ONE update; Esc commits; empty-new-box discards; properties panel writes patches;
  store undo after an edit restores previous content.

## Task 8 — OCR engine: detection, geometry, pipeline

**Goal:** the pure OCR machinery, fully Node-tested, Tesseract injected.

- `packages/pdf-engine/src/textSourceDetect.ts` (NEW, pure):
  `classifyPage(items: PositionedItem[], pageAreaPt): 'born-digital' | 'scanned'` — heuristic:
  scanned iff fewer than 10 items OR total glyph coverage under ~0.5% of page area; tune against
  synthetic fixtures; document thresholds as constants.
- `packages/pdf-engine/src/ocrGeometry.ts` (NEW, pure): `OcrWord = {text, confidence: 0..100,
  bbox: {x0,y0,x1,y1} /* px, top-left origin */}`;
  `wordBoxToPdfRect(bbox, renderScale, pageHeightPt): RectPts` (flip y, divide by scale);
  `estimateFontSize(bboxHeightPx, renderScale)` (≈ 0.75 × box height in points, clamped 4–200);
  `groupWordsIntoLines(words)` — cluster by vertical overlap (same approach as
  `exportDocx.ts` `reconstructPage`), each line → `{text: words joined by spaces, bounds: union,
  fontSizePt, confidence: min|avg}`.
- `packages/pdf-engine/src/ocr.ts` (NEW): `runOcr(image: ImageDataLike | Blob, opts: {createWorker:
  () => Promise<OcrWorkerLike>, onProgress?, signal?}): Promise<OcrWord[]>` where `OcrWorkerLike`
  is a minimal structural interface (`recognize`, `terminate`) so tesseract.js satisfies it and
  tests fake it. Map tesseract word results (`data.words[].bbox/confidence/text`) → `OcrWord`.
  Handle abort (terminate worker) and always terminate on completion/error.
- `buildTextObjectsFromOcr(words, {page, renderScale, pageHeightPt}): TextObject[]` — lines →
  text objects (`source:'ocr'`, `confidence` normalized 0–1, `fontFamily 'sans'`,
  `color '#111111'`). Put it here (engine) so the web hook stays thin.
- Export everything from `index.ts`.
- Tests: detect classification fixtures (born-digital dense page, sparse stamp page, empty
  scan); geometry exact-math cases; line grouping on synthetic two-line word sets; `runOcr` with
  a fake worker returns mapped words, propagates progress, aborts cleanly;
  `buildTextObjectsFromOcr` produces valid `TextObjectSchema` objects (Zod-parse them).

## Task 9 — OCR web: assets, run button, metering, born-digital fast path

**Goal:** the user-facing OCR flow, fully client-side, metered.

- Add `tesseract.js` (v5/v6 — latest) to `apps/web` dependencies. Create
  `apps/web/src/features/text/ocrAssets.ts`: lazy `configureOcr()` that dynamic-imports the
  worker/core/traineddata URLs (`tesseract.js/dist/worker.min.js?url`,
  `tesseract.js-core/tesseract-core-simd.wasm?url`; for `eng.traineddata` either bundle the
  `.gz` under `apps/web/src/assets/` with `?url` or vendor it — NO CDN/network fetch at runtime;
  add the file via pnpm package or a committed asset. If the traineddata file is too large to
  commit (>25 MB it is not; eng is ~11 MB) commit it under `apps/web/public/ocr/`). Verify
  `pnpm run build` succeeds and the initial bundle does NOT grow (lazy chunks only).
- `useOcr.ts` hook: `runPageOcr(pageIndexes)` →
  1. `POST /api/entitlements/consume {metric:'ocr', count: nPages}` — on `LIMIT_EXCEEDED` /
     `PLAN_REQUIRED` show the standard upsell and stop.
  2. Per page: `extractPositionedText` → `classifyPage`; born-digital → convert existing
     positioned items into line-grouped text objects DIRECTLY (no Tesseract, and do NOT consume
     for those pages — do detection BEFORE consume and only meter the scanned pages; if zero
     scanned pages, skip consume entirely).
  3. Scanned pages: render at 200 DPI (reuse the viewer render path or
     `renderPdfPageToImageData` on the current composed doc bytes — simplest correct source:
     the page's source PDF via `DocSourceRegistry`), `runOcr` with the real Tesseract
     `createWorker`, `buildTextObjectsFromOcr`, add each via `useObjectsStore.add` (one
     snapshot per page batch is fine — use a single grouped add if the store gains `addMany`;
     adding `addMany(objs)` as one undo step is preferred).
  4. Progress UI: determinate bar fed by Tesseract progress events + per-page count.
- `OcrRunButton.tsx` in the text tool group: "Run OCR" (current page) + "OCR all pages"
  dropdown; disabled with tooltip while running; shows `ocrPagesThisPeriod/ocrPagesPerMonth`
  meter like other meters.
- Low-confidence rendering: text objects with `confidence < 0.6` get a subtle dotted underline
  in `EditLayer` (tooltip: "Low OCR confidence — click to correct").
- Tests (jsdom, fake worker/api): consume called with the scanned-page count only; born-digital
  page yields text objects with no consume; `LIMIT_EXCEEDED` shows upsell and adds nothing;
  low-confidence class applied. E2e is NOT required for real Tesseract (heavy); add a skipped/
  env-gated e2e placeholder only if trivial.

## Task 10 — Docs, polish, final sweep

- Update `CLAUDE.md`: WS3/WS4 are now implemented — document the text/blur/redaction variants,
  `PageRasterizer` injection, OCR assets pattern, new entitlements (metrics/features), and the
  redaction-safety invariant (blur test asserts text survives; never "fix" it).
- Update `docs/superpowers/specs/2026-07-06-00-overview-and-reconciliation.md` status header:
  implemented; open decisions resolved per `docs/architecture/03-editor-expansion.md`.
- README (root or apps/web): one section on the new tools incl. the OCR asset/download note and
  compression honesty copy.
- Tooltip sweep: every new control from Tasks 2–9 has a one-sentence tooltip (WS1 convention).
- Ensure `pnpm run lint`, `pnpm run typecheck`, `pnpm run test`, and `pnpm run build` are all
  green; fix anything found. Run `pnpm --filter @pdfsuite/web run test:e2e` if Playwright
  browsers are installed; report (do not install browsers if missing — note it instead).
