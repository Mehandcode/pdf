# OCR + Editable Real-Text Layer — Design Spec

**Workstream 4 of 4** (the largest/riskiest). Date: 2026-07-06. Status: proposed.
Conforms to `docs/architecture/00-foundation.md` (CANONICAL) and `01-frontend-pdf-engine.md`;
introduces additive amendments called out in §4. Sibling specs: recent-files-and-ux-polish,
image-documents-and-insertion, image-editing-and-compression.

> **Terminology note:** everything in this workstream is surfaced to the user as **"OCR"** —
> the recognition action *and* the resulting text-editing tools ("OCR text", "Edit OCR",
> "Add OCR text"). Internally the feature is a **text-object layer**; this doc uses the
> internal names. Keep the user-facing labels as "OCR …".

---

## 1. Summary & scope

### Goal
Turn PDFSuite from an annotation tool into a light **document editor**: recognise text in
scanned/image pages into **real, editable text**, let the user click into any recognised text
and change wording / font family / size / colour, and let them **type entirely new text
anywhere** and position it precisely — all client-side, exported as genuine selectable PDF text.

### In scope
- **Text-source detection** per page: born-digital (already has an extractable text layer) vs
  image/scanned (needs OCR).
- **OCR recognition** of scanned pages via **Tesseract.js**, bundled locally (no CDN), run in a
  worker with cooperative yielding, producing positioned words mapped to **PDF points**.
- A new **`text` document object** (a variant of the shared additive `objects[]` union — see §4)
  with content, position, font family/size/colour, alignment.
- **Editing UX**: a DOM contenteditable overlay layer for click-to-edit, new-text insertion,
  drag-to-position, and a text property panel (family/size/colour/alignment).
- **Undo/redo** for text objects via a per-page **`ObjectOps`** command stack (mirrors
  `AnnotationOps`), reset on page-sequence ops and project load.
- **Export** of text objects through `exportPdf.ts` via pdf-lib `drawText`, with a defined font
  strategy (standard-14 mapping + embedded fonts via fontkit).
- **Metering**: OCR *recognition* is compute-heavy → a new additive `ocr` consume metric + plan
  cap. Typing/editing existing text objects is **not** metered.

### Explicitly out of scope (owned elsewhere)
- The `objects[]` union scaffold itself and the `image` variant → **WS2** (image-documents).
- `blur` / `redaction` region variants and true content destruction → **WS3**. This spec only
  *depends* on redaction to remove text under a redaction (see §8).
- Rich-text runs (mixed styles inside one text object), tables, reflow/layout engine,
  multi-column reconstruction, spell-check, translation. A text object is **single-style**
  (one family/size/colour). This keeps the model and WYSIWYG export tractable; revisit later.
- Editing the underlying raster pixels (that's WS3 image editing).

### Recommendation up front
Build this as its **own multi-stage sub-cycle** (§7) — it is far larger than the other three
workstreams combined. Ship the **manual text object** (type/position/style/export) *before* OCR:
it delivers user value immediately, exercises the whole object→render→export→undo pipeline, and
de-risks the schema, so OCR later only has to *produce* text objects that already work.

---

## 2. Approaches considered

### 2A. OCR engine & bundling — **Tesseract.js v5 in a dedicated worker, assets via Vite `?url`** ✅ recommended
`tesseract.js` runs a WASM build of Tesseract in a Web Worker. It needs three asset groups at
runtime: the **worker script**, the **core WASM** (`tesseract-core-simd.wasm`), and **language
`traineddata`** (`eng.traineddata.gz`, ~10–15 MB). Foundation §2 forbids CDNs, so all three are
imported as local assets with Vite `?url` and handed to Tesseract via its `workerPath` /
`corePath` / `langPath` options — exactly mirroring the existing pdf.js pattern
(`configureWorker(pdfWorkerUrl)` in `apps/web/src/main.tsx`).

- *Alternative — server-side OCR:* rejected. Violates the client-first, server-untrusting
  principle (§ core principle); the server never renders/transforms document content. Would also
  mean shipping the document bytes to the server for OCR, which is exactly what the architecture
  avoids.
- *Alternative — cloud OCR API (Google/AWS/Azure):* rejected. External data egress of
  privileged legal documents is a non-starter for the target users; also a CDN/network dependency.

**Language packs:** ship **English only** at first (`eng`), lazy-loaded on first OCR run and
cached in IndexedDB/Cache Storage by Tesseract. Additional languages are a later additive
concern (a language selector feeding Tesseract's `loadLanguage`).

**Bundle-size mitigation:** the `traineddata` and core WASM are **lazy-loaded** — dynamic
`import(... ?url)` only when the user first invokes OCR — so they never inflate the initial SPA
bundle. Only OCR users pay the download, once.

### 2B. Editing surface — **DOM contenteditable overlay** ✅ recommended (vs canvas text editor)
The viewer is already a **3-canvas-per-page** stack (raster / text / vector) plus a lazy wet-ink
canvas, with a `TextLayer` DOM layer for pdf.js selectable text. Add a **4th layer: an "edit
layer"** — an absolutely-positioned DOM container, one `contenteditable` box per `text` object,
positioned/sized via `coords.ts` (`rectToViewport`) and font-scaled by the viewport scale.

- *Why DOM over canvas:* browsers give us caret, selection, IME/accessibility, and cursor keys
  for free. A canvas text editor would require reimplementing text editing from scratch — huge,
  bug-prone, and worse for a11y (a legal-tool requirement). The tradeoff is **WYSIWYG drift**
  between DOM rendering and pdf-lib export; §5 constrains fonts/styles to a small set with known
  metrics to keep drift acceptable, and export is the source of truth previewed on screen.
- Editing is **modal to a dedicated OCR/Text tool** (like other tools in `AnnotateToolbar`), so
  the edit layer only intercepts pointer/keyboard events when that tool is active; otherwise it's
  `pointer-events:none` and non-focusable and never interferes with annotate/select.

### 2C. Data model — **`text` variant of the shared `objects[]` union** ✅ (per orchestrator spine)
Text objects are **not annotations** (they have font metadata, are editable content, and export
as page content rather than PDF annotation dictionaries). Overloading the pinned `AnnotationSchema`
would pollute it (every annotation would grow font fields) and fight the reconciliation spine.
Instead they live in the new additive **`ProjectPayloadSchema.objects: DocObject[]`** discriminated
union (scaffold from WS2), as `type: 'text'`.

- *Alternative — extend `AnnotationSchema.tool` with `'text'`:* rejected — see above; also
  annotations export via `drawAnnotation`, but text needs font embedding and a different draw
  path, and would drag font fields onto every tool's validation.

---

## 3. Architecture & data flow

### Package placement
```
shared        objects[] union incl. TextObjectSchema (§4); ConsumeMetric += 'ocr';
              PLAN_LIMITS.ocrPagesPerMonth; EntitlementsDTO.usage.ocrPagesThisPeriod.
pdf-engine    ocr.ts (Tesseract orchestration, pure-ish; injectable worker factory),
              textSourceDetect.ts (born-digital vs scanned heuristic, PURE),
              ocrGeometry.ts (Tesseract word bbox px -> PDF points, PURE),
              objectOps.ts (per-page undo/redo for objects, mirrors annotationOps.ts),
              fontMap.ts (family -> pdf-lib StandardFont | embedded font key, PURE),
              exportText.ts (draw one TextObject onto a PDFPage; called by exportPdf.ts).
api           entitlements: add 'ocr' metric + monthly counter (additive migration).
web           features/text/ : EditLayer.tsx, TextBox.tsx, TextPropertiesPanel.tsx,
              OcrRunButton.tsx, useOcr.ts; stores/objects.ts (zustand); worker asset wiring
              in main.tsx (configureOcr(...)); AnnotateToolbar gains the OCR tool group.
```
`pdf-engine` stays framework-agnostic and NODE-testable: OCR's Tesseract dependency is injected
(a `createOcrWorker` factory param) so the pure geometry/detection/font/export logic is unit-
tested without a browser, and the worker is only wired in the web app.

### Recognition data flow (scanned page)
1. User activates **OCR tool** and clicks **"Run OCR"** on a page (or selection).
2. Web calls `POST /api/entitlements/consume {metric:'ocr', pages:n}` **first** (§4); a
   `LIMIT_EXCEEDED`/`PLAN_REQUIRED` stops here with the standard upsell.
3. `textSourceDetect(page)` decides: if `extractPositionedText(page)` already yields a solid text
   layer → **skip OCR**, offer to import the existing text as editable objects directly (free,
   no Tesseract). Else → rasterise the page (reuse the viewer's raster / a `renderPageToCanvas`
   at a fixed OCR DPI, e.g. 200) and feed the bitmap to `ocr.ts`.
4. `ocr.ts` runs Tesseract with `maybeYield`-style cooperation (Tesseract already runs in its own
   worker, so the main thread stays free; progress events drive a determinate progress bar).
5. `ocrGeometry.ts` maps each recognised **word** bbox (image px, top-left origin) → **PDF points**
   (bottom-left, y-up) using the page's render scale, and estimates `fontSize` from bbox height.
   Words are grouped into **line-level `text` objects** (one editable box per line — a good
   balance between per-word noise and per-paragraph over-merging; reuse the line-clustering idea
   already proven in `exportDocx.ts` `reconstructPage`).
6. Objects are added to `stores/objects.ts` via an `ObjectOps` `add` command (undoable), tagged
   `source:'ocr'` with per-object `confidence`. Low-confidence objects render with a subtle
   underline hint (not flashing — professional restraint).

### Editing data flow
- Clicking a `text` object with the OCR tool focuses its `contenteditable` box. Typing edits a
  working copy; on blur / Esc-commit, a single `modify` command captures before/after (mirrors
  annotation modify semantics), so one edit = one undo step.
- **New text**: click empty space with the OCR tool → create an empty `text` object at that point
  with the current default style, focus it (an `add` command; discarded if left empty).
- **Position**: drag a text box (when not in text-caret mode — e.g. drag its border/handle) →
  `modify` of its `rect`. Snapping/handles reuse the selection affordance pattern from the
  annotation layer.
- **Style**: the properties panel writes `fontFamily/fontSize/color/align` via `modify`. Panel is
  a sibling of the existing per-tool style controls in `AnnotateToolbar`.

### Export data flow
`exportPdf.ts` gains an **`objects` input** and, after `draw-annotations`, a **`draw-objects`**
phase that dispatches per object type. For `text`, `exportText.ts`:
- resolves `fontFamily` via `fontMap.ts` to a pdf-lib `StandardFont` or an embedded font
  (registered once per doc via `registerFontkit` + `embedFont(ttfBytes)`, cached like `pngCache`);
- computes the baseline: pdf-lib `drawText` anchors at the baseline lower-left, our `rect` is the
  box lower-left → `baselineY = rect.y + descent(font, size)`; draws with `size`, `color` (hex→rgb
  reusing `hexToRgb`), and `align` handled by measuring `font.widthOfTextAtSize`;
- multi-line content: split on `\n`, advance by `fontSize * lineHeight` per line.
Rotation stays a page-level concern (`setRotation`), never applied to stored text coords (§5.2.1).

---

## 4. Contract changes (additive amendments)

All additive; pinned `AnnotationSchema` is untouched. Amends foundation §4.5 (project payload),
§4.2/§6.6/§7.3 (usage/metering), §7.1 (plan limits).

### 4.1 `shared/project.ts` — the shared `objects[]` union (scaffold owned by WS2; this spec adds the `text` variant)
```ts
// TextObjectSchema — a positioned, single-style editable text box (PDF points, LL-anchored).
export const FontFamilySchema = z.enum([
  'sans',    // Helvetica / embedded Inter-ish
  'serif',   // Times
  'mono',    // Courier
]); // extend additively later; each maps to an embeddable font in fontMap.ts
export type FontFamily = z.infer<typeof FontFamilySchema>;

export const TextObjectSchema = z.object({
  type: z.literal('text'),
  id: z.string().uuid(),
  page: z.number().int().min(0),          // index into pages[] — remapped by pageSequence (§4.6)
  rect: RectPtsSchema,                      // box in PDF points, x,y = LOWER-LEFT
  content: z.string().max(20_000),          // may contain '\n'
  fontFamily: FontFamilySchema,
  fontSize: z.number().min(1).max(1600),    // PDF points
  bold: z.boolean().default(false),
  italic: z.boolean().default(false),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  align: z.enum(['left', 'center', 'right']).default('left'),
  lineHeight: z.number().min(0.8).max(4).default(1.2),
  opacity: z.number().min(0).max(1).default(1),
  source: z.enum(['ocr', 'manual']),        // provenance
  confidence: z.number().min(0).max(1).optional(), // OCR only
});
export type TextObject = z.infer<typeof TextObjectSchema>;

// DocObjectSchema is the shared discriminated union (WS2 owns the scaffold + 'image';
// WS3 adds 'blur'/'redaction'; this spec contributes 'text'):
//   z.discriminatedUnion('type', [ImageObjectSchema, TextObjectSchema, BlurRegionSchema, RedactionRegionSchema])
// ProjectPayloadSchema gains:  objects: z.array(DocObjectSchema).default([])
```
- **Backward-compat:** `objects` defaults to `[]`; existing projects (schemaVersion 1) load
  unchanged. **Decision:** treat `objects` as a v1-additive field (nullable/defaulted) rather than
  bumping `schemaVersion`, consistent with how `settings`/`docMetadata` use `.default()`. If the
  org prefers an explicit bump, `schemaVersion` → `z.union([z.literal(1), z.literal(2)]).default(2)`
  is the alternative; recommend **no bump** (defaulted field is sufficient and simpler).
- **All object variants carry `page:int` and get remapped by `pageSequence.ts`** (shared change
  with WS2 — every page-sequence op must remap `objects[].page` exactly as it remaps
  `annotations[].page`). Enumerated here so the orchestrator wires it once.

### 4.2 `shared/entitlements.ts` — OCR metering (additive)
```ts
// PlanLimits gains:
ocrPagesPerMonth: number;   // -1 = unlimited
// PLAN_LIMITS: free -> 10, premium -> -1 (proposed; product to confirm)
// EntitlementsDTO.limits gains ocrPagesPerMonth; .usage gains ocrPagesThisPeriod
```
`ConsumeMetric` (api `entitlements/service.ts`) `= 'export' | 'comparison' | 'ocr'`.
`consume(db,userId,'ocr', n)` increments the monthly `usage_counters` row for metric `ocr` by the
page count (atomic `ON CONFLICT` increment, same pattern as export), enforcing
`ocrPagesPerMonth` server-side. Manual text creation/editing is **not** metered.

### 4.3 API
- **New DB migration** (committed `.sql`): none for schema *tables* beyond the existing
  `usage_counters` (metric is a string column) — verify `usage_counters.metric` is not a
  constrained enum; if it is, additive migration to allow `'ocr'`.
- `POST /api/entitlements/consume` accepts `metric:'ocr'` with a `pages` count (bounded; server
  re-derives the cap). No new route.
- **Save validation:** `limits.ts` `checkSavePayloadBytes` already caps payload; OCR can generate
  many text objects, so add `checkObjectCount`/size guidance and count `objects.length` toward a
  reasonable additive cap (mirror `checkAnnotationCount`). Enumerated for the orchestrator.

---

## 5. Engine / API / Web work breakdown

**shared**
- Add `FontFamilySchema`, `TextObjectSchema`; contribute `text` to `DocObjectSchema`; add
  `objects` to `ProjectPayloadSchema`; extend `PlanLimits`/`EntitlementsDTO`; `ConsumeMetric`.

**pdf-engine (all Node-unit-testable; Tesseract injected)**
- `textSourceDetect.ts` — `classifyPage(items, pageArea): 'born-digital' | 'scanned'` (pure;
  coverage/word-count heuristic).
- `ocrGeometry.ts` — `wordBoxToPdfRect(box, renderScale, pageHeightPt)`, `estimateFontSize(boxH)`,
  `groupWordsIntoLines(words)` (pure).
- `fontMap.ts` — `resolveFont(family, bold, italic): StandardFont | EmbeddedFontKey` (pure).
- `exportText.ts` — `drawTextObject(page, obj, fontCtx)` (pure w/ pdf-lib; Node-testable).
- `objectOps.ts` — `ObjectOps` class mirroring `AnnotationOps` (add/delete/modify/clearPage,
  per-page stacks, `resetAllStacks`). **Shared with WS2/WS3** (all objects use it) — this spec
  proposes it; orchestrator makes it the single object-undo engine.
- `ocr.ts` — `runOcr(bitmap, {createWorker, onProgress, signal}): Promise<OcrWord[]>` (worker
  injected; thin, integration-tested).
- Extend `exportPdf.ts`: add `objects: DocObject[]` to `ExportPdfInput`, a `draw-objects` phase,
  and a `fontCtx` (fontkit registration + embedded-font cache).

**api**
- `entitlements/service.ts`: `'ocr'` metric in `consume`/`resolveEntitlements`; plan cap.
- `projects/limits.ts`: object count/size check; ensure `objects` passes save validation.
- Migration if `usage_counters.metric` is enum-constrained.

**web**
- `main.tsx`: `configureOcr({ workerUrl, coreUrl, langUrl })` via Vite `?url` (lazy dynamic import).
- `stores/objects.ts`: objects state + `ObjectOps` wiring (mirrors `stores/annotations.ts`).
- `features/text/`: `EditLayer` (4th viewer layer), `TextBox` (contenteditable), 
  `TextPropertiesPanel` (family/size/colour/align/bold/italic), `OcrRunButton` + progress,
  `useOcr` hook (consume → detect → recognise → add objects).
- `AnnotateToolbar`: an **OCR tool group** — "OCR text (recognise)", "Add text", plus the text
  property controls when a text object/tool is active; premium-lock per plan (`TOOL_PLAN_MAP`
  analogue for OCR, gated on `ocrPagesPerMonth`/plan).
- `ExportDialog`: pass `objects` into `exportPdf`; text objects now appear in output.
- Tooltips (one sentence each) for every new control, per WS1 conventions.

---

## 6. Testing strategy

Repo is TDD-heavy; favour **pure** helpers so OCR's nondeterminism is quarantined.
- `ocrGeometry.test.ts` — deterministic: fixture Tesseract word boxes → assert exact PDF-point
  rects and font-size estimates for known page heights/scales; line grouping on synthetic words.
- `textSourceDetect.test.ts` — born-digital vs scanned classification on synthetic `PositionedItem[]`.
- `fontMap.test.ts` — every `FontFamily × {bold,italic}` resolves to a defined font.
- `exportText.test.ts` — draw a `TextObject`, re-open the exported PDF with pdf.js, run
  `extractPositionedText`, assert the string is present and positioned within tolerance of `rect`
  (proves round-trip: edited text IS real selectable text). Also assert alignment offsets and
  multi-line advance.
- `objectOps.test.ts` — add/modify/delete/clearPage + undo/redo parity with `AnnotationOps`;
  `resetAllStacks` after a page op.
- `ocr.test.ts` — inject a **fake OCR worker** returning canned words; asserts the pipeline
  (consume-gate → detect → recognise → object creation) without real Tesseract. A single
  **opt-in** integration test may run real Tesseract on a tiny bundled PNG behind an env flag
  (kept out of the default `vitest run` for speed/determinism).
- api: `entitlements` tests for the `ocr` metric cap (free cap hit → `LIMIT_EXCEEDED`); save
  round-trips a payload with `objects`.
- web (jsdom): `EditLayer` positions a box from a fake viewport; commit emits one `modify`.

---

## 7. Staged build plan (each stage green before the next)

**Sub-cycle A — manual text objects (no OCR yet):**
1. shared: `objects[]` + `TextObjectSchema` (coordinate with WS2 on the union scaffold);
   save/load round-trip green.
2. engine: `objectOps.ts` + `fontMap.ts` + `exportText.ts`; `exportPdf` `draw-objects` phase;
   export round-trip test green.
3. web: `EditLayer` + `TextBox` + "Add text" tool + `TextPropertiesPanel`; type/style/position/
   undo working; export shows real text.

**Sub-cycle B — OCR recognition:**
4. engine: `textSourceDetect` + `ocrGeometry` (pure, tested) + `ocr.ts` (fake worker).
5. web: Tesseract asset wiring (`configureOcr`, lazy load), `OcrRunButton` + progress, `useOcr`
   producing text objects from a scanned page.
6. shared/api: `ocr` metric + plan cap + consume-gate; free-cap upsell.

**Sub-cycle C — polish:**
7. born-digital "import existing text as editable" fast path (no Tesseract); low-confidence hints;
   embedded non-standard fonts; language selection groundwork.

---

## 8. Risks & open questions

- **WYSIWYG drift (DOM vs pdf-lib):** on-screen contenteditable metrics won't perfectly match
  embedded-font export. *Mitigation:* small curated font set with known metrics; render the edit
  box using the SAME font family the export will use (web-font faces bundled to match the embedded
  TTFs); treat export as source of truth and offer an export preview.
- **Bundle/download weight:** `eng.traineddata` (~10–15 MB) + core WASM. *Mitigation:* lazy-load
  on first OCR only; cache; English-only initially. Never in the initial SPA bundle.
- **OCR accuracy on poor scans** (skew, low DPI, stamps, handwriting). *Mitigation:* render at a
  sane OCR DPI, expose confidence, keep everything editable so users can fix; set expectations in
  copy. Deskew/preprocess is a later enhancement.
- **Save payload size:** OCR of a long document can create thousands of text objects and blow
  `maxSavePayloadBytes` (free 2 MB / premium 5 MB). *Mitigation:* line-level grouping (not word),
  object-count cap with clear UX, and only persisting objects the user keeps.
- **Legal correctness of "OCR replace":** if a user edits OCR'd text expecting the original scan
  to change, the raster underneath is unchanged unless covered/redacted. *Decision:* default is a
  **visible editable overlay over the untouched raster**; "cover original" draws an opaque box; to
  truly remove underlying content the user must use **WS3 redaction**. Make this explicit in UI
  copy — an edited overlay is not redaction.

### Cross-workstream dependencies (must reconcile at implementation)
- **WS2 owns** the `objects[]` union scaffold + `image` variant; this spec adds `text`. The
  `objects` field on `ProjectPayloadSchema` and the `pageSequence.ts` remap of `objects[].page`
  are **shared, single-owner** changes — WS2 lands them, WS4 extends.
- **`ObjectOps`** (per-page object undo) is proposed here but is **shared** by all object types
  (image/text/blur/redaction) — orchestrator should make it the one object-undo engine, parallel
  to `AnnotationOps`.
- **WS3 redaction over text:** a redaction region covering a `text` object must **destroy** that
  object (remove it from `objects[]` on export/bake), not just paint over it — same guarantee WS3
  gives for native/OCR raster text. WS3 owns the destruction logic; it must include `text` objects
  in its intersection sweep.
- **WS1** provides tooltip/sizing conventions and the toolbar patterns the OCR tool group follows;
  if WS1 adds a `highlight` ToolId, that's independent of this spec.
