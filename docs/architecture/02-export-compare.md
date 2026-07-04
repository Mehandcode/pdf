# 02 — Export & Compare Engines (Stages 5 & 6)

Status: **Downstream spec, conforms to `00-foundation.md` (CANONICAL)**.
Covers Stage 5 (export/print/share) and Stage 6 (compare) in implementation-ready depth:
data structures, algorithms, function signatures, pseudo-code. No implementation here.

Conformance anchors: foundation §3 file layout (`pdf-engine/exportPdf.ts`, `exportDocx.ts`,
`textDiff.ts`, `rasterCompare.ts`, `history.ts`, `docSource.ts`), §4.5 `PageRef`,
§4.6 annotation↔page binding, §5.2 `Annotation` / `ToolId`, §5.2.1 coordinate convention,
§7 entitlements + `POST /api/entitlements/consume`.
Any divergence is listed in §13 (Amendments) — nothing diverges silently.

Target packages:

- `packages/pdf-engine` — all algorithms in this spec (framework-agnostic, no React, Node-testable
  where possible).
- `apps/web/src/features/export/` — export dialog, print, share UI.
- `apps/web/src/features/compare/` — compare setup + result views.
- `apps/web/src/stores/compare.ts` — compare session state (zustand).

---

## 0. Shared preliminaries

### 0.1 Document registry (`pdf-engine/src/docSource.ts`)

Both engines consume sources through the registry pinned in foundation §3. Canonical interface
(the Stage 2/4 spec owns creation; Stage 5/6 only *reads* it):

```ts
// docSource.ts
export interface DocumentSource {
  documentId: string;                 // documents.id (uuid) — key used by PageRef.documentId
  role: 'primary' | 'merged';
  bytes: Uint8Array;                  // original immutable PDF bytes (fetched via GET …/content, or local file pre-save)
  pdfjs: PDFDocumentProxy;            // pdf.js handle, loaded once per source (viewer already has it)
}

export interface DocumentRegistry {
  get(documentId: string): DocumentSource;          // throws RegistryError('UNKNOWN_DOCUMENT') if absent
  list(): DocumentSource[];
}
```

`bytes` is authoritative for export (pdf-lib loads from bytes, never from pdf.js). `pdfjs` is
authoritative for text extraction (DOCX, textDiff) and rendering (rasterCompare).

pdf-lib documents are **not** stored in the registry; `exportPdf` loads them per run and releases
them after (they hold parsed object graphs; keeping them resident duplicates memory already held
by `bytes` + pdf.js). Loading is cached only within a single export run.

### 0.2 Page selection model (shared by export dialog and DOCX)

A *selection* is `number[]` of **indices into the project `pages: PageRef[]` array** (0-based,
foundation §4.6 space), in output order, no duplicates. `undefined` selection ⇒ all pages in
current order. Selections are produced by the range parser (§7.2) from 1-based user input, or by
“current page” / organiser multi-select.

Annotation remapping under selection: `Annotation.page` indexes the *full* `pages[]`. For a
subset export, build `outputIndexByProjectIndex: Map<number, number>` from the selection; drop
annotations whose page is not in the map; rebind kept annotations to the output index. This is a
pure derivation at export time — stored project data is never mutated.

```ts
// exportPdf.ts / exportDocx.ts shared helper (module-private, unit-tested)
function planSelection(pages: PageRef[], annotations: Annotation[], selection?: number[]): {
  orderedRefs: { ref: PageRef; projectIndex: number }[];   // output order
  annotationsByOutputIndex: Map<number, Annotation[]>;
}
// Validation: every s ∈ selection must satisfy 0 ≤ s < pages.length and be unique,
// else throw ExportError('BAD_SELECTION').
```

### 0.3 Typed errors

```ts
// pdf-engine/src/errors.ts additions (or module-local — implementer's choice, but codes are pinned)
export type ExportErrorCode =
  | 'SOURCE_ENCRYPTED'      // pdf-lib refused an encrypted source (should not happen: server rejects at upload)
  | 'SOURCE_PARSE_FAILED'   // pdf-lib could not parse source bytes
  | 'BAD_SELECTION'
  | 'UNKNOWN_DOCUMENT'      // PageRef.documentId not in registry
  | 'CANCELLED'             // AbortSignal fired
  | 'EMPTY_TEXT';           // DOCX: zero extractable text across the whole selection (warning-grade)

export class ExportError extends Error { constructor(public code: ExportErrorCode, message?: string) {…} }
```

### 0.4 Cooperative yielding (UI responsiveness contract)

All long loops in this spec (page copy, annotation draw, text extraction, diff, pixel scan) use:

```ts
async function maybeYield(state: { last: number }, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new ExportError('CANCELLED');
  const now = performance.now();
  if (now - state.last > 16) {                 // ≥ one frame budget consumed
    await new Promise<void>(r => setTimeout(r, 0));   // (scheduler.yield() when available)
    state.last = performance.now();
  }
}
```

Pinned policy: check at least once per page (export), per page-pair (diff), per 64k-pixel chunk
(raster). This is what keeps a 2000-page premium export from freezing the tab (foundation R7).

---

# PART A — EXPORT (Stage 5)

## 1. `pdf-engine/src/exportPdf.ts` — flattened vector PDF build

### 1.1 Public signature

```ts
export interface DocMetadata { title?: string; author?: string; subject?: string; keywords?: string }

export interface ExportProgress {
  phase: 'load-sources' | 'copy-pages' | 'draw-annotations' | 'serialize';
  done: number;                     // units of current phase (pages, sources, or 1)
  total: number;
}

export interface ExportPdfInput {
  registry: DocumentRegistry;
  pages: PageRef[];                 // full project order (foundation §4.5)
  annotations: Annotation[];        // foundation §5.2; page = index into pages[] (§4.6)
  docMetadata: DocMetadata;         // projects.doc_metadata
  selection?: number[];             // §0.2; undefined = all pages
  onProgress?: (p: ExportProgress) => void;
  signal?: AbortSignal;
}

export async function exportPdf(input: ExportPdfInput): Promise<Blob>;  // type 'application/pdf'
```

Runs entirely client-side (foundation P1). Node-testable: pdf-lib is pure TS, so Stage 5 unit
tests run `exportPdf` in Vitest with `Blob` from Node ≥ 18.

### 1.2 Top-level algorithm

```
exportPdf(input):
  plan = planSelection(pages, annotations, selection)                    # §0.2

  # -- phase load-sources --------------------------------------------------
  neededDocIds = unique(plan.orderedRefs.map(r => r.ref.documentId))
  srcLib = new Map<documentId, PDFDocument>()
  for (i, docId) of neededDocIds:
      bytes = registry.get(docId).bytes                                  # throws UNKNOWN_DOCUMENT
      try:
          srcLib[docId] = await PDFDocument.load(bytes)                  # NO ignoreEncryption
      catch e:
          throw ExportError(e is EncryptedPDFError ? 'SOURCE_ENCRYPTED' : 'SOURCE_PARSE_FAILED')
      progress('load-sources', i+1, neededDocIds.length); maybeYield()

  out = await PDFDocument.create()

  # -- phase copy-pages -----------------------------------------------------
  # Batch-copy per source with UNIQUE indices (one PDFObjectCopier per copyPages call ⇒
  # shared resources (fonts, XObjects) are copied once per source, not once per page).
  # Duplicate PageRefs to the same (docId, srcIdx) need an INDEPENDENT page dict (they may
  # carry different rotation / annotations), and a single copier caches by source ref —
  # so each extra occurrence gets its own one-page copyPages call (fresh copier).
  copied = new Map<`${docId}#${srcIdx}`, PDFPage[]>()                    # queue per key
  for docId of neededDocIds:
      occurrences = plan.orderedRefs.filter(r => r.ref.documentId == docId)
      uniqueIdx   = unique(occurrences.map(r => r.ref.sourcePageIndex))  # validated < pageCount by server §4.5
      firstCopies = await out.copyPages(srcLib[docId], uniqueIdx)
      zip into copied[key].push(page)
      for each occurrence beyond the first per (docId, srcIdx):
          [dup] = await out.copyPages(srcLib[docId], [srcIdx])           # fresh copier ⇒ independent dict
          copied[key].push(dup)

  outPages: PDFPage[] = []
  for (k, {ref}) of plan.orderedRefs:
      page = copied[`${ref.documentId}#${ref.sourcePageIndex}`].shift()
      out.addPage(page)
      # ---- rotation reconciliation (§1.3) ----
      effective = (page.getRotation().angle + ref.rotation) mod 360      # source /Rotate is additive base
      page.setRotation(degrees(effective))
      outPages.push(page)
      progress('copy-pages', k+1, orderedRefs.length); maybeYield()

  # NOTE: copyPages deep-copies the page dict INCLUDING /Annots — original in-document link
  # annotations (and any pre-existing digital-signature widget appearances) survive verbatim.
  # We never delete or rewrite /Annots; we only APPEND (comments, URL-region links, §1.5/§1.6).

  # -- phase draw-annotations ------------------------------------------------
  ctx = makeDrawCtx(out)                                                 # caches embedded fonts/images (§1.4)
  n = 0; total = count of annotations kept by plan
  for (outIdx, page) of outPages:
      for a of plan.annotationsByOutputIndex.get(outIdx) ?? []:
          drawAnnotation(out, page, a, ctx)                              # dispatch table §1.5
          progress('draw-annotations', ++n, total); maybeYield()

  # -- metadata (§1.7), then phase serialize --------------------------------
  writeDocMetadata(out, docMetadata)
  progress('serialize', 0, 1)
  bytes = await out.save({ useObjectStreams: true })                     # smaller output; yields internally
  progress('serialize', 1, 1)
  return new Blob([bytes], { type: 'application/pdf' })
```

### 1.3 Rotation reconciliation — DECISION: `setRotation`, never transform coordinates

**The problem.** Annotations are stored in the **unrotated source-page coordinate space**
(foundation §5.2.1: PDF points, bottom-left origin of the unrotated page). The exported page must
display with `PageRef.rotation` applied (additive to the source page's intrinsic `/Rotate`,
§4.5). Naively rotating coordinates would require a per-annotation affine transform and would
desynchronise from the viewer's math.

**The decision.** Set the page's `/Rotate` key via `page.setRotation(degrees((srcRotate +
ref.rotation) % 360))` and draw ALL annotation content in **unrotated content space, unchanged**.
No coordinate transform, ever.

**Why this is correct (and pinned by §5.2.1: “Export applies rotation via pdf-lib page
rotation”):**

1. PDF `/Rotate` is a *display* instruction: the viewer rotates the fully composed page —
   content stream **and** annotation `/Rect`s — at render time. Content-stream operators
   (`m`,`l`,`re`,`S`,`f`, image `cm`) and annotation rectangles are all expressed in the page's
   default user space, which `/Rotate` does not change.
2. pdf-lib's `drawX` helpers and `pushOperators` write into the content stream in that same
   default user space; stored annotation coordinates are already in it (1:1, no flip).
3. The viewer renders with `pdfjsPage.getViewport({ rotation: (pdfjsPage.rotate + ref.rotation) %
   360, scale })`, and `convertToPdfPoint` inverts *the whole viewport transform*, so stored
   coordinates are unrotated-space by construction. Export via `/Rotate` therefore reproduces the
   screen exactly — same rotation applied to page content and annotations together.
4. Order-independence: because `/Rotate` doesn't touch coordinates, it is irrelevant whether
   `setRotation` happens before or after drawing. We set it in the copy loop for locality.

Appended PDF annotation objects (comment `/Text`, link `/Link`) also give `/Rect` in default user
space; viewers rotate them with the page (they do not carry the `NoRotate` flag). No special
casing.

### 1.4 Draw context — shared embedded resources

```ts
interface DrawCtx {
  doc: PDFDocument;
  font: PDFFont | null;                          // lazy StandardFonts.Helvetica (only if ever needed)
  pngCache: Map<string, PDFImage>;               // key: annotation.content (data-URI string) → embedded PNG
}
function makeDrawCtx(doc: PDFDocument): DrawCtx;
```

`pngCache` guarantees a signature PNG placed on N pages is embedded **once** (same `PDFImage`
XObject reused by every `drawImage`).

Color/opacity helpers:

```ts
function hexToRgb(hex: `#${string}`): { r: number; g: number; b: number };   // 0..1 components → rgb()
```

### 1.5 Per-tool vector drawing (dispatch table)

```ts
function drawAnnotation(doc: PDFDocument, page: PDFPage, a: Annotation, ctx: DrawCtx): void {
  switch (a.tool) {
    case 'pen':            return drawPolyline(page, pts(a), { color: a.color, width: a.thickness, opacity: a.opacity });
    case 'line':           return drawPolyline(page, pts(a), { color: a.color, width: a.thickness, opacity: a.opacity }); // exactly 2 pts
    case 'highlighter':    return drawPolyline(page, pts(a), { color: a.color, width: a.thickness, opacity: a.opacity, blendMode: BlendMode.Multiply });
    case 'rect':           return drawRect(page, a);
    case 'text-highlight': return drawQuadFills(page, a);
    case 'text-underline': return drawQuadRule(page, a, 'underline');
    case 'text-strikeout': return drawQuadRule(page, a, 'strikeout');
    case 'comment':        return appendCommentAnnot(doc, page, a);
    case 'link':           return appendLinkAnnot(doc, page, a);
    case 'signature':      return a.pointsOrBounds.type === 'points'
                                  ? drawPolyline(page, pts(a), { color: a.color, width: a.thickness, opacity: a.opacity })
                                  : drawUploadedSignature(page, a, ctx);
  }
}
```

Everything except `comment` and `link` is **flattened vector content-stream output** — never a
raster, never an image of a stroke (foundation P5). `comment` and `link` are real PDF annotation
objects because their value *is* interactivity.

#### 1.5.1 `drawPolyline` — pen, line, highlighter, drawn signature

**Decision: low-level operators, not `drawSvgPath`.** pdf-lib's `drawSvgPath` interprets path
data in SVG's y-**down** convention and flips it against an anchor point — using it would force
us to negate every y, throwing away the “stored coordinates match pdf-lib 1:1” property pinned in
§5.2.1. Raw path operators consume our points untouched:

```ts
interface StrokeOpts { color: string; width: number; opacity: number; blendMode?: BlendMode }

function drawPolyline(page: PDFPage, points: Pt[], o: StrokeOpts): void {
  // points.length ≥ 2 guaranteed by AnnotationSchema
  const gs = ensureExtGState(page, { CA: o.opacity, BM: o.blendMode ?? 'Normal' });  // §1.5.2
  const { r, g, b } = hexToRgb(o.color);
  page.pushOperators(
    pushGraphicsState(),                       // q
    setGraphicsState(gs),                      // /GSn gs
    setStrokingColor(rgb(r, g, b)),            // r g b RG
    setLineWidth(o.width),                     // w   (PDF points — thickness is already points, §5.2)
    setLineCap(LineCapStyle.Round),            // 1 J  (round: smooth pen ends, no miter spikes)
    setLineJoin(LineJoinStyle.Round),          // 1 j
    moveTo(points[0].x, points[0].y),          // x0 y0 m   — stored PDF points used VERBATIM
    ...points.slice(1).map(p => lineTo(p.x, p.y)),
    stroke(),                                  // S
    popGraphicsState(),                        // Q
  );
}
```

Pen point lists arrive pre-smoothed/resampled by `smoothing.ts` at creation time (Stage 3);
export does zero smoothing. `line` is the same call with its 2 points (any Shift-snap already
happened at creation). Drawn `signature` identical to pen.

#### 1.5.2 `ensureExtGState` — opacity + multiply blend (highlighter)

The highlighter requirement is an ExtGState with `/BM /Multiply` (so ink multiplies with page
content underneath instead of occluding it), combined with stroke alpha:

```ts
function ensureExtGState(page: PDFPage, o: { CA: number; BM: 'Normal' | 'Multiply' }): PDFName {
  // Deduplicate per page: cache key `${o.CA}/${o.BM}` on a WeakMap<PDFPage, Map<string, PDFName>>.
  const dict = page.doc.context.obj({
    Type: 'ExtGState',
    CA: o.CA,        // stroking alpha
    ca: o.CA,        // non-stroking alpha (rect fills, quad fills reuse this helper)
    BM: o.BM,        // ← /BM /Multiply for highlighter
  });
  return addToPageResources(page, 'ExtGState', dict);   // page.node.newExtGState(...) in pdf-lib
}
```

(pdf-lib's high-level `blendMode:`/`opacity:` draw options generate exactly this dict; we pin the
explicit form because `pushOperators` bypasses the high-level options.)

#### 1.5.3 `drawRect` — hollow / filled

```ts
function drawRect(page: PDFPage, a: Annotation): void {
  const b = a.pointsOrBounds;                   // type 'bounds': x,y = LOWER-LEFT corner (§5.2)
  const { r, g, b: bl } = hexToRgb(a.color);
  const filled = a.fill === true;               // ⚠ `fill` flag — see Amendment A2
  page.drawRectangle({
    x: b.x, y: b.y, width: b.width, height: b.height,   // verbatim — pdf-lib rect anchor is also lower-left
    borderColor: rgb(r, g, bl),
    borderWidth: a.thickness,
    color: filled ? rgb(r, g, bl) : undefined,
    opacity: a.opacity,                         // fill alpha
    borderOpacity: a.opacity,
  });
}
```

#### 1.5.4 `drawQuadFills` / `drawQuadRule` — text markups from quads

Stored shape: `{ type:'quads', rects: RectPts[] }`, one rect per selected line fragment, PDF
points, lower-left anchored (§5.2). All three markups are flattened vectors:

```ts
function drawQuadFills(page: PDFPage, a: Annotation): void {       // text-highlight
  const c = hexToRgb(a.color);
  for (const q of a.pointsOrBounds.rects)
    page.drawRectangle({ x: q.x, y: q.y, width: q.width, height: q.height,
                         color: rgb(c.r, c.g, c.b), opacity: a.opacity,
                         blendMode: BlendMode.Multiply });          // multiply keeps glyphs legible
}

function drawQuadRule(page: PDFPage, a: Annotation, kind: 'underline' | 'strikeout'): void {
  const c = hexToRgb(a.color);
  for (const q of a.pointsOrBounds.rects) {
    const w = a.thickness > 0 ? a.thickness : Math.max(0.75, q.height * 0.06);  // sane default rule weight
    const y = kind === 'underline'
      ? q.y + w / 2                              // hugging the quad bottom (≈ descender line)
      : q.y + q.height * 0.5;                    // vertical middle of the line box
    page.drawLine({ start: { x: q.x, y }, end: { x: q.x + q.width, y },
                    thickness: w, color: rgb(c.r, c.g, c.b), opacity: a.opacity });
  }
}
```

#### 1.5.5 `appendCommentAnnot` — real PDF `/Text` (sticky note) annotation

**Decision: `/Text` subtype, not FreeText.** A `/Text` annotation renders in every viewer using
the viewer's built-in icon + popup, with **no appearance stream required**; FreeText demands a
correct `/DA` + appearance stream to render at all in strict viewers. Comment content lives in
the popup, matching our on-screen comment UX.

```ts
function appendCommentAnnot(doc: PDFDocument, page: PDFPage, a: Annotation): void {
  const b = a.pointsOrBounds;                    // 'bounds' anchor (§5.2)
  const c = hexToRgb(a.color);
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [b.x, b.y, b.x + b.width, b.y + b.height],   // default user space (rotation-safe, §1.3)
    Contents: PDFHexString.fromText(a.content ?? ''),  // comment text (UTF-16BE-safe)
    T: PDFHexString.fromText(a.author),                // author attribution
    M: PDFString.fromDate(new Date(a.timestamp)),      // D:YYYYMMDD… modified date
    C: [c.r, c.g, c.b],
    Name: 'Comment',                                   // icon
    Open: false,
    F: 4,                                              // Print flag: comments appear when printed
  });
  appendToAnnots(page, doc.context.register(annot));   // §1.6
}
```

#### 1.5.6 `appendLinkAnnot` — real `/Link` with URI action

```ts
function appendLinkAnnot(doc: PDFDocument, page: PDFPage, a: Annotation): void {
  const b = a.pointsOrBounds;                          // 'bounds' region
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [b.x, b.y, b.x + b.width, b.y + b.height],
    Border: [0, 0, 0],                                 // invisible border — region is styled on screen only
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(a.content!) },  // content = absolute https URL (§5.2)
    F: 4,
  });
  appendToAnnots(page, doc.context.register(annot));
}
```

Clicking the region in Acrobat/Preview/Chrome opens `a.content` — Stage 5 acceptance criterion.

#### 1.5.7 `drawUploadedSignature` — embedded PNG placed at bounds

```ts
async function drawUploadedSignature(page: PDFPage, a: Annotation, ctx: DrawCtx): Promise<void> {
  let img = ctx.pngCache.get(a.content!);
  if (!img) {
    const pngBytes = dataUriToBytes(a.content!);       // strip "data:image/png;base64," → Uint8Array
    img = await ctx.doc.embedPng(pngBytes);            // one XObject per distinct data URI (§1.4)
    ctx.pngCache.set(a.content!, img);
  }
  const b = a.pointsOrBounds;                          // placement bounds chosen by user; aspect fixed at placement time
  page.drawImage(img, { x: b.x, y: b.y, width: b.width, height: b.height, opacity: a.opacity });
}
```

(Because this is async, `drawAnnotation`'s signature is `Promise<void>` in practice; the dispatch
loop `await`s each call. All other branches resolve synchronously.)

### 1.6 Appending to `/Annots` without disturbing originals

```ts
function appendToAnnots(page: PDFPage, ref: PDFRef): void {
  const existing = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (existing) { existing.push(ref); return; }        // originals stay first — we only append
  const arr = page.doc.context.obj([ref]);
  page.node.set(PDFName.of('Annots'), arr);
}
```

Guarantee restated: `copyPages` deep-copies each source page's object graph including `/Annots`,
so **original in-PDF links and existing signature widgets survive export unmodified**; our code
path only ever appends new refs.

### 1.7 Document metadata

```ts
function writeDocMetadata(doc: PDFDocument, m: DocMetadata): void {
  if (m.title)    doc.setTitle(m.title);
  if (m.author)   doc.setAuthor(m.author);
  if (m.subject)  doc.setSubject(m.subject);
  if (m.keywords) doc.setKeywords(m.keywords.split(/[,;]\s*/).filter(Boolean)); // stored as one string (§5.2 ProjectPayload)
  doc.setProducer('PDFSuite');
  doc.setCreator('PDFSuite');
  doc.setModificationDate(new Date());
}
```

---

## 2. `pdf-engine/src/exportDocx.ts` — text-only DOCX export

### 2.1 Signature

```ts
export interface ExportDocxInput {
  registry: DocumentRegistry;       // uses .pdfjs handles
  pages: PageRef[];
  selection?: number[];             // §0.2; undefined = all
  docMetadata: DocMetadata;         // → docx core properties (title, creator, subject, keywords)
  onProgress?: (p: { phase: 'extract' | 'build'; done: number; total: number }) => void;
  signal?: AbortSignal;
}

export async function exportDocx(input: ExportDocxInput): Promise<Blob>;
// Blob type 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
// Throws ExportError('EMPTY_TEXT') only if EVERY selected page yields zero items — callers may
// still deliver the file on partial emptiness (per-page placeholder, §2.4).
```

Annotations are **not** exported to DOCX (text-content export only — matches Stage 5
deliverable: “DOCX contains selected pages' text”). `PageRef.rotation` is ignored (text order is
rotation-independent in extraction space).

### 2.2 Per-page extraction → line/paragraph reconstruction

pdf.js `page.getTextContent()` yields `TextItem { str, transform: [a,b,c,d,e,f], width, height,
hasEOL }` where `e = tx` (x), `f = ty` (baseline y, PDF points, y-up), `width` in points.

```
reconstructPage(pdfjsPage) -> ParagraphText[]:
  items ← getTextContent().items, drop items with str.trim() === ''
  toks  ← items.map(it => { x: it.transform[4], y: it.transform[5],
                            w: it.width, h: it.height || 10, str: it.str })

  # ---- line grouping: cluster by baseline y ----
  sort toks by (y DESC, x ASC)                       # y-up ⇒ top of page first
  lines ← []
  for t of toks:
      L = last(lines)
      if L exists AND |t.y - L.y| ≤ max(2, 0.4 * t.h):    # same visual baseline (2pt floor for tiny fonts)
          L.toks.push(t);  L.y = mean-of-members          # running centroid keeps drifting baselines together
      else:
          lines.push({ y: t.y, toks: [t] })

  # ---- intra-line ordering + word spacing ----
  for L of lines:
      sort L.toks by x ASC
      text ← L.toks[0].str
      for i in 1..:
          gap = L.toks[i].x - (L.toks[i-1].x + L.toks[i-1].w)
          text += (gap > 0.25 * L.toks[i].h ? ' ' : '') + L.toks[i].str   # ≥ quarter-em gap ⇒ word space
      L.text = collapseWhitespace(text);  L.x0 = L.toks[0].x

  # ---- paragraph heuristics ----
  gaps ← [ lines[i-1].y - lines[i].y  for i in 1.. ]      # positive, y-up
  g    ← median(gaps) or 14
  paras ← [];  cur ← []
  for (i, L) of lines:
      newPara = i > 0 AND (
           gaps[i-1] > 1.5 * g                            # vertical whitespace break
        OR L.x0 - lines[i-1].x0 > 1.5 * medianCharWidth   # fresh indent
      )
      if newPara AND cur.length: paras.push(join(cur, ' ')); cur ← []
      cur.push(L.text)
  if cur.length: paras.push(join(cur, ' '))
  return paras
```

The same tokenizer core (item → positioned tokens) is shared with `textDiff.ts` §8.2 — factor it
as `extractPositionedText(pdfjsPage)` inside pdf-engine (module-private export for both files).

### 2.3 DOCX assembly (`docx` package)

```
buildDocx(pagesOfParagraphs: ParagraphText[][], meta) -> Blob:
  children ← []
  for (i, paras) of pagesOfParagraphs:
      for (j, p) of paras:
          children.push(new Paragraph({
              children: [new TextRun(p)],
              pageBreakBefore: (j === 0 && i > 0),        # each PDF page starts a new DOCX page
          }))
  doc ← new Document({
      creator: meta.author ?? 'PDFSuite', title: meta.title, subject: meta.subject,
      keywords: meta.keywords,
      sections: [{ properties: {}, children }],
  })
  return await Packer.toBlob(doc)
```

Selected-pages vs all-pages: `planSelection` (§0.2) decides which `(PageRef → pdfjs page)` list is
extracted; extraction resolves the pdf.js page via
`registry.get(ref.documentId).pdfjs.getPage(ref.sourcePageIndex + 1)` (pdf.js is 1-based).

### 2.4 No-text-layer pages

A page with zero text items (scanned page — foundation R5) contributes a single italic
placeholder paragraph: `[Page N contains no extractable text]` (N = 1-based output position). If
*every* selected page is empty, throw `ExportError('EMPTY_TEXT')`; the dialog surfaces “This
document appears to be scanned — DOCX export would be empty” **before** delivering nothing.
(No OCR — out of scope per R5.)

---

## 3. Delivery: download, print, share (`apps/web/src/features/export/deliver.ts`)

All three consume the **same already-generated Blob** (see §4 two-step dialog — delivery never
re-runs the engines and never re-consumes the meter).

### 3.1 Anchor download (universal baseline)

```ts
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;           // sanitizeFilename(project.name) + '.pdf' | '.docx'
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);   // revoke after the download has started
}
```

### 3.2 Print — hidden iframe of the exported PDF blob

```ts
export async function printPdfBlob(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  iframe.src = url;
  document.body.appendChild(iframe);
  try {
    await onceLoaded(iframe, 10_000);            // load event, 10 s timeout
    iframe.contentWindow!.focus();
    iframe.contentWindow!.print();               // Chromium/Edge/Safari: prints the PDF viewer content
  } catch {
    window.open(url, '_blank');                  // fallback: viewerless browsers (PDF plugin disabled,
  }                                              // some Firefox configs) → open tab, user prints there
  // cleanup on window 'afterprint' or 60 s fallback timer: iframe.remove(); URL.revokeObjectURL(url)
}
```

Print always operates on the **exported flattened PDF** (annotations vector-drawn, rotation
applied) — never on the live canvas — so print output ≡ export output by construction.

### 3.3 Web Share

```ts
export function canShareFile(file: File): boolean {
  return typeof navigator.share === 'function'
      && typeof navigator.canShare === 'function'
      && navigator.canShare({ files: [file] });
}

export async function shareBlob(blob: Blob, filename: string, title: string): Promise<'shared'|'fallback'> {
  const file = new File([blob], filename, { type: blob.type });
  if (!canShareFile(file)) { downloadBlob(blob, filename); return 'fallback'; }
  try { await navigator.share({ files: [file], title }); return 'shared'; }
  catch (e) {
    if (e.name === 'AbortError') return 'shared';        // user dismissed the sheet — not an error
    downloadBlob(blob, filename); return 'fallback';     // NotAllowedError / DataError → fallback
  }
}
```

**Feature-detection order (pinned):** (1) `navigator.share` exists → (2) `navigator.canShare`
exists → (3) `canShare({files})` true for *this* file → call `share`; any step failing falls to
anchor download. The Share button is rendered disabled-with-tooltip when detection fails at page
load (probed with a tiny synthetic `File`).

**Transient-activation constraint:** `navigator.share` must run inside a user gesture. This is
why delivery is a separate step from generation (§4): the blob already exists when the user
clicks Share, so the call happens synchronously within the click handler.

---

## 4. Export dialog UX + `consume('export')` ordering

Component: `apps/web/src/features/export/ExportDialog.tsx`. State machine:

```
configure ──[Generate]──▶ granting ──▶ generating ──▶ ready ──[Download|Print|Share]──▶ (stay in ready)
     ▲                        │ 403          │ error
     └── upsell ◀─────────────┘              ▼
                                        error (retry → granting again)
```

### 4.1 Configure step

- Format: `PDF` | `DOCX (text only)`.
- Pages: `All pages` | `Current page` | `Custom range` — custom uses `parsePageRanges` (§7.2)
  against `pages.length`, live-validated, errors inline.
- Advisory meter: “`{remaining}` of `{limits.exportsPerMonth}` exports left this month” from the
  entitlements store (`GET /api/entitlements/me` mirror; `-1` renders as “Unlimited”). Advisory
  only — foundation P3.
- DOCX + a selection known to lack text layers (viewer has that info for loaded pages) shows a
  non-blocking warning banner.

### 4.2 Grant ordering (NORMATIVE — foundation §7.2 row “Exports/month”)

The grant is obtained **before any pdf-lib / extraction work runs**. Exact sequence on
*Generate*:

```
1. disable Generate, show spinner ("Checking your plan…")
2. POST /api/entitlements/consume  body {metric: 'export'}          # session+csrf; §5.3
3a. 200 {allowed:true, remaining} → update entitlements store (usage.exportsThisPeriod), proceed:
       result = format === 'pdf' ? await exportPdf(…) : await exportDocx(…)
       → 'ready' step: filename input + Download / Print / Share buttons
3b. 403 LIMIT_EXCEEDED {details:{limit, used, resetsAt}} →
       upsell view inside the dialog: "You've used {used}/{limit} free exports this month.
       Resets {resetsAt}." + [Upgrade to Premium] → navigate /pricing (billing feature).
       Generate stays disabled until plan changes.
3c. 401 AUTH_REQUIRED → prompt sign-in (export/compare metering requires a session; anonymous
       in-memory editing (P2) ends at the export gate — sign-in modal, then retry from step 2).
3d. network failure / 5xx → error state with Retry. NOTE: a timeout is ambiguous (the increment
       may have landed). Retry may consume a second unit; v1 accepts this (rare; consume is
       rate-limited 30/min) — surfaced in the error copy.
```

**One grant per generation.** Download/Print/Share of the already-generated blob do **not**
re-consume. Changing format or page selection invalidates the blob → next Generate consumes
again. Rationale: the metered unit is “producing an export artifact”, and the two-step dialog
makes that boundary visible to the user.

**Failure after grant:** if `exportPdf`/`exportDocx` throws after a successful consume, the unit
is spent (no refund endpoint exists and foundation pins grant-before-engine). Mitigation:
sources were already validated server-side at upload (INVALID_PDF / encrypted rejected —
§5.3 `POST /projects`), so post-grant engine failures are exceptional, not routine. Documented
user-facing copy: error toast + “this export was counted; contact support if it repeats”.

---

## 5. Export edge cases (normative behaviors)

| # | Case | Behavior |
|---|------|----------|
| E1 | Source bytes encrypted (should be impossible — server rejects at upload) | `PDFDocument.load` **without** `ignoreEncryption` → catch → `ExportError('SOURCE_ENCRYPTED')` → error state. Never export a silently-decrypted doc. |
| E2 | Source bytes unparseable (corrupted cache/fetch) | `ExportError('SOURCE_PARSE_FAILED')`; UI offers “Re-download source” (re-fetch `GET …/content`, ETag-validated) then retry generation (no new consume — see E3). |
| E3 | Engine failure after grant | Unit spent (§4.2). The dialog's Retry after an *engine* (not grant) failure re-runs the engine **without** a new consume — the grant for this generation attempt is held in dialog state until a blob is produced or the dialog closes. |
| E4 | DOCX page with no text layer | Placeholder paragraph (§2.4); all-empty → `EMPTY_TEXT` warning before delivery. |
| E5 | Very large docs (2000 pages / 100 MB premium) | Chunked phases with `onProgress` → determinate progress bar per phase; `maybeYield` ≥ once per page keeps the main thread interactive; `save({useObjectStreams:true})` bounds output size; sources are loaded once (bytes already resident from the viewer — no double fetch). No worker for pdf-lib in v1 (structured-cloning 100 MB into a worker costs more than it saves; yielding is sufficient — revisit only if telemetry disagrees). |
| E6 | Duplicated pages (same source page twice) | Independent page dicts via per-occurrence `copyPages` (§1.2) — divergent rotations/annotations per copy are safe. |
| E7 | Original in-PDF links & signature appearances | Survive verbatim: `copyPages` preserves `/Annots`; we only append (§1.6). Acceptance test asserts an original link still resolves in the output. |
| E8 | Cancellation (dialog closed mid-generation) | `AbortController.abort()` → `ExportError('CANCELLED')` swallowed; partial `PDFDocument` garbage-collected. The consumed unit is spent (same policy as E3). |
| E9 | Signature PNG data-URI malformed (tampered payload) | `dataUriToBytes`/`embedPng` throw → treat as E3 engine failure; annotation payloads are schema-validated ≤ 200 KB PNG at save (§5.2) so this is tamper-only. |

---

# PART B — COMPARE (Stage 6)

## 6. Compare setup

Route `/compare` (feature `apps/web/src/features/compare/`). Inputs are two PDFs, sides labeled
**A (old / left)** and **B (new / right)**.

### 6.1 Document pickers

Each side offers: (a) a saved project's source document (project picker → document list from
`ProjectDTO.documents`, bytes via `GET /api/projects/:id/documents/:docId/content`), or (b) a
local file (never uploaded — foundation P1/P2; compare is purely client-side). Each pick loads a
pdf.js `PDFDocumentProxy` and records `pageCount`. State:

```ts
interface CompareSide { label: 'A' | 'B'; name: string; pdfjs: PDFDocumentProxy; pageCount: number; rangeInput: string; }
```

### 6.2 Page-range parser — `pdf-engine/src/pageRange.ts` (new file, Amendment A3)

Grammar (whitespace tolerant, 1-based, inclusive):

```
ranges  := WS? range (WS? ',' WS? range)* WS?
range   := int (WS? '-' WS? int)?          # "8" or "1-5"
int     := [0-9]+                          # no sign, no leading '+'
```

```ts
export type RangeParseError =
  | { code: 'SYNTAX';       position: number }         // unexpected char / empty segment
  | { code: 'OUT_OF_BOUNDS'; page: number; max: number }
  | { code: 'REVERSED';     from: number; to: number } // "5-2"
  | { code: 'EMPTY' };

export function parsePageRanges(input: string, pageCount: number):
  { ok: true; pages: number[] } | { ok: false; error: RangeParseError };
// pages: 0-based indices, expanded in written order, duplicates dropped keeping first
// occurrence ("3,1-4" → [2,0,1,3]). "1-5,8" with pageCount ≥ 8 → [0,1,2,3,4,7].
// Validation: 1 ≤ from ≤ to ≤ pageCount per range; whole-string must parse (no trailing junk).
```

Pure function, unit-tested exhaustively (foundation Stage 6 “range parser” test). Reused by the
export dialog's custom-range field (§4.1) with the project's `pages.length`.

### 6.3 Pairing pages across the two ranges

```ts
export interface PagePairing { pairIndex: number; aPage: number | null; bPage: number | null }
// zip by position: pairs[i] = { aPage: aPages[i] ?? null, bPage: bPages[i] ?? null }
// length = max(aPages.length, bPages.length); a null side means the pair is a whole-page
// insertion (aPage null) or deletion (bPage null) — textDiff degenerates naturally (§8.4).
```

The UI previews the pairing as a two-column list (“A p.3 ⟷ B p.3”, “— ⟷ B p.9 (added page)”)
before the user commits.

### 6.4 Grant ordering — `consume('comparison')` BEFORE any engine work

Identical protocol to §4.2 with `metric: 'comparison'` (foundation §7.2 row “Comparisons/month”,
free cap 3/month): *Compare* button → `POST /api/entitlements/consume {metric:'comparison'}` →
200 starts the pipeline (§11), 403 renders the upsell with `{limit, used, resetsAt}`, 401 prompts
sign-in. One grant covers the whole compare session (all pairs, both text and raster modes,
recomputation on mode toggle) — the metered unit is “a comparison run of two documents”. Changing
either document or either range ends the session; a new Compare consumes again.

---

## 7. (reserved — section number kept aligned with task list; ranges covered in §6.2)

---

## 8. `pdf-engine/src/textDiff.ts` — text diff engine

### 8.1 Canonical result types (PINNED — the compare views and tests build on these exactly)

```ts
import type { DiffRect } from './textDiff';    // shape identical to RectPts: PDF points, lower-left anchor

export interface DiffRect { x: number; y: number; width: number; height: number }

export type DiffOp = 'equal' | 'insert' | 'delete';

export interface HunkSide {
  startWord: number;   // inclusive word-token index on this side's page
  endWord: number;     // inclusive
  startChar: number;   // [startChar, endChar) into this side's normalized page text
  endChar: number;
  rects: DiffRect[];   // on-page highlight rectangles (line-merged, §8.5) — green (insert, B side)
}                      // or red struck-through (delete, A side)

export interface Hunk {
  id: number;                    // 0..n-1, global, ordered: by pairIndex, then document position
  pairIndex: number;             // index into DiffResult.pagePairs
  op: DiffOp;
  text: string;                  // the normalized span text (for the summary list / tooltips)
  a: HunkSide | null;            // null iff op === 'insert'
  b: HunkSide | null;            // null iff op === 'delete'
  changePartner: number | null;  // Hunk.id of the adjacent opposite-op hunk when this delete+insert
}                                // adjacency forms a "changed" pair (§8.6); else null

export interface PagePair {
  pairIndex: number;
  aPage: number | null;          // 0-based page index in doc A; null = page exists only in B
  bPage: number | null;
  aSize: { width: number; height: number } | null;   // PDF points (unrotated), for overlay scaling
  bSize: { width: number; height: number } | null;
  hunkIds: number[];             // hunks of this pair, in document order
  status: 'pending' | 'ready' | 'error';             // lazy computation state (§11)
}

export interface DiffCounts { added: number; removed: number; changed: number }

export interface DiffResult {
  pagePairs: PagePair[];
  hunks: Hunk[];                 // all non-equal hunks first-class; equal hunks are INCLUDED
                                 // (op:'equal') so unified view can render context, but they get
                                 // no ids in pagePairs.hunkIds navigation? — NO: hunkIds lists
                                 // ONLY non-equal hunks (navigation targets). Equal hunks keep
                                 // ids but are skipped by next/prev.
  counts: DiffCounts;
}
```

### 8.2 Word extraction with positions

Shares `extractPositionedText` with §2.2. Output per page:

```ts
interface WordToken { text: string; rect: DiffRect }

interface PageWords {
  words: WordToken[];
  joined: string;        // normalized page text: words joined by single ' '
  offsets: number[];     // offsets[i] = char offset of words[i].text within joined
  size: { width: number; height: number };
}

async function extractPageWords(pdf: PDFDocumentProxy, pageIndex0: number): Promise<PageWords>;
```

```
extractPageWords:
  page ← pdf.getPage(pageIndex0 + 1)
  { width, height } ← page.getViewport({scale: 1}).viewBox-derived unrotated size
  items ← getTextContent().items (skip whitespace-only)
  words ← []
  for it of items:                                 # split each item into words with proportional x
      x0 ← it.transform[4]; y ← it.transform[5]; h ← it.height || 10
      parts ← split it.str on /\s+/ keeping char offsets [s, e) per part
      for (s, e, word) of parts:
          # proportional-width approximation: pdf.js gives item width, not per-glyph advances.
          wx  ← x0 + it.width * (s / it.str.length)
          ww  ← it.width * ((e - s) / it.str.length)
          words.push({ text: normalize(word),      # NFC + collapse internal whitespace
                       rect: { x: wx, y: y - 0.2*h, width: ww, height: 1.2*h } })
                       # baseline → box: drop 0.2h for descenders, 1.2h total line box
  joined  ← words.map(w => w.text).join(' ')
  offsets ← prefix sums (offsets[0]=0; offsets[i]=offsets[i-1]+words[i-1].text.length+1)
```

The proportional-width split is an approximation (exact per-glyph advances aren't exposed by
`getTextContent`); it is accurate enough for highlight rectangles because most items are single
words or short runs, and error is bounded by one item's width. Pinned as the v1 method; noted
under foundation R5 (text-layer quality) — raster mode is the fallback for pathological PDFs.

**Normalization (pinned):** Unicode NFC; every whitespace run → single space; no case folding,
no punctuation stripping (a punctuation change is a real change). Applied identically to both
sides so jsdiff sees stable input (“whitespace stability” unit test).

### 8.3 Per-pair diff

```ts
import { diffWordsWithSpace } from 'diff';   // jsdiff — foundation-pinned

export async function diffPagePair(
  aWords: PageWords | null,                   // null for whole-page insert
  bWords: PageWords | null,
  pairIndex: number,
  nextHunkId: () => number,
): Promise<{ hunks: Hunk[] }>;
```

```
diffPagePair:
  aText ← aWords?.joined ?? '';  bText ← bWords?.joined ?? ''
  parts ← diffWordsWithSpace(aText, bText)
  aCur ← 0; bCur ← 0; hunks ← []
  for part of parts:
      len ← part.value.length
      aSpan ← part.added   ? null : [aCur, aCur + len);  if !part.added:   aCur += len
      bSpan ← part.removed ? null : [bCur, bCur + len);  if !part.removed: bCur += len
      if part.value.trim() === '': continue            # pure-whitespace parts move cursors only
      op ← part.added ? 'insert' : part.removed ? 'delete' : 'equal'
      hunks.push({
        id: nextHunkId(), pairIndex, op,
        text: part.value.trim(),
        a: aSpan ? spanToSide(aWords, aSpan) : null,   # §8.5
        b: bSpan ? spanToSide(bWords, bSpan) : null,
        changePartner: null,                            # filled by coalesce pass §8.6
      })
  return { hunks }
```

### 8.4 Whole-page inserts/deletes

`aWords === null` ⇒ jsdiff returns one `added` part covering the entire B text ⇒ a single
`insert` hunk whose `b.rects` is the full-page word set (rendered as a page-level “added page”
banner + green wash rather than thousands of word rects — the view checks
`hunk.b.startWord === 0 && hunk.b.endWord === words.length - 1`). Symmetric for deletions.
No special engine code — it degenerates naturally.

### 8.5 Span → rectangles mapping (`spanToSide`) — the hard part, pinned

```
spanToSide(pw: PageWords, [s, e)) -> HunkSide:
  # 1. char span → word range, via binary search on the offsets prefix array
  i ← greatest index with offsets[i] ≤ s                    # first word overlapping the span
  j ← greatest index with offsets[j] <  e                   # last word overlapping
  # guard: skip leading/trailing separator chars — if s lands on the joining space
  # (offsets[i] + words[i].text.length ≤ s), advance i by 1.

  # 2. collect word rects, merge per visual line
  rects ← []
  for w of pw.words[i..j]:
      last ← rects.last
      if last exists AND |w.rect.y - last.y| < 0.5 * last.height     # same line (baseline tolerance)
                    AND w.rect.x - (last.x + last.width) < 2 * spaceWidth:
          last.width ← (w.rect.x + w.rect.width) - last.x            # extend line run
          last.height ← max(last.height, w.rect.height)
      else:
          rects.push(copy(w.rect))
  return { startWord: i, endWord: j, startChar: s, endChar: e, rects }
```

Merging per line keeps `rects` small (one rect per line touched, mirroring the `quads` idea from
§5.2) and makes strikethrough rendering trivial (one horizontal rule per rect at
`y + height * 0.5`).

Invariant (unit-tested): concatenating `pw.words[i..j].text` with single spaces ⊇ the trimmed
part text; rects are all within the page box.

### 8.6 Change coalescing + counts (pinned semantics)

Raw jsdiff ops stay on the hunks (`insert`/`delete`/`equal`). A **changed** pair is a `delete`
hunk immediately followed (next non-equal hunk in the same pair, with no intervening `equal`
hunk) by an `insert` hunk — jsdiff emits replacements exactly this way:

```
coalesce(hunks):                       # per pairIndex, in order
  for consecutive non-equal (h1, h2) with h1.op='delete' AND h2.op='insert'
      AND no 'equal' hunk between them:
      h1.changePartner ← h2.id;  h2.changePartner ← h1.id

counts:
  changed ← number of partner PAIRS
  added   ← count(op='insert' AND changePartner=null)
  removed ← count(op='delete' AND changePartner=null)
```

Navigation (§9.3) treats a partnered pair as **one** stop. The “known fixture pair reports exact
expected insert/delete counts” acceptance criterion pins these rules.

### 8.7 Top-level engine entry

```ts
export interface TextDiffInput {
  a: PDFDocumentProxy; b: PDFDocumentProxy;
  pairing: PagePairing[];                       // §6.3
  onPairDone?: (pairIndex: number, partial: DiffResult) => void;   // incremental UI fill
  signal?: AbortSignal;
}
export async function computeTextDiff(input: TextDiffInput): Promise<DiffResult>;
// Iterates pairs in order; maybeYield between pairs; PageWords cached per (side, pageIndex)
// so overlapping ranges don't re-extract. Throws ExportError('CANCELLED') on abort.
```

---

## 9. Compare views (`apps/web/src/features/compare/`)

### 9.1 Rendering modes

- **Side-by-side** (default ≥ 1024 px): two synchronized panes; pane A renders page `aPage` with
  red overlays from `hunk.a.rects`, pane B renders `bPage` with green overlays from
  `hunk.b.rects`. Scroll-sync by pair: scrolling pane A to pair k scrolls pane B to pair k
  (proportional within the pair for different page heights).
- **Unified**: one pane, per pair: page B's canvas as the base; deletions rendered as red
  struck-through *text chips* in a gutter strip anchored at the deletion's A-side line y
  (deleted content no longer exists on B's page, so it cannot be overlaid in place); insertions
  as green overlays in place. Equal hunks provide context in the (optional) text list panel.

Overlay geometry: rects are PDF points; convert with the standard viewer transform
(`toViewportPoint`, `coords.ts`) at the pane's current viewport — same code path as annotation
rendering, so zoom/rotation are automatically correct.

Styling (pinned): insertions `rgba(46, 160, 67, 0.35)` fill; deletions `rgba(248, 81, 73, 0.35)`
fill **plus** a 1.5 px line at `y + height/2` (strike-through). Active hunk gets a 2 px outline
and is scrolled into view centered.

### 9.2 Summary + next/previous

Header: `“{added} added · {removed} removed · {changed} changed”` from `DiffResult.counts`, plus
`n / total` position for the active stop. **Next/Prev** iterate *stops*: the ordered list of
non-equal hunks where a partnered delete+insert pair collapses to one stop (§8.6). Keyboard:
`n` / `p` (and `F7`-style bindings optional).

### 9.3 Back/forward via `NavigationHistory` (foundation `pdf-engine/src/history.ts`)

`history.ts` is the **same structure** the Stage 2 viewer uses — a generic linear
back/forward stack with truncate-on-new-branch semantics (push while not at the tip discards the
forward branch), already unit-tested for push/back/forward/truncate:

```ts
// history.ts (canonical, generic — viewer instantiates NavigationHistory<{page: number}>)
export class NavigationHistory<T> {
  push(entry: T): void;        // truncates any forward branch, appends, moves cursor to tip
  back(): T | null;            // cursor-1 entry or null
  forward(): T | null;
  current(): T | null;
  canBack(): boolean; canForward(): boolean;
}
```

Compare instantiates `NavigationHistory<CompareNavEntry>` with:

```ts
interface CompareNavEntry { pairIndex: number; hunkIndex: number }   // hunkIndex = position in the stops list
```

Wiring (in `stores/compare.ts`):

- Every *navigation act* pushes: Next/Prev, clicking a hunk in the summary list, clicking an
  overlay rect. Plain scrolling does **not** push (mirrors the viewer rule: jumps push, scroll
  doesn't).
- **Back/Forward buttons** call `history.back()/forward()` and apply the returned entry:
  set active stop → scroll both panes to that pair → flash the hunk outline. Applying a
  history-restored entry does **not** push (guard flag), exactly like the viewer's
  restore path.
- Scroll restoration: applying an entry scrolls to the hunk's rect (centered), which restores the
  compared-page scroll deterministically — no separate scroll offsets stored (the hunk anchor IS
  the scroll state).
- Reuse rationale: identical semantics (linear stack, branch truncation, restore-without-push)
  means zero new history code and the Stage 6 “NavigationHistory reuse for diff entries” unit
  test only asserts the type instantiation behaves — the structure itself is already covered by
  Stage 2 tests.

Browser history is **not** wired for compare stops in v1 (unlike viewer page jumps): stops are
sub-page state; polluting `history.pushState` per stop breaks browser-back-to-setup expectations.
The in-app Back/Forward buttons are the contract surface (Stage 6 acceptance: “back returns to
previously viewed diff and restores scroll”).

### 9.4 Per-page mode toggle

Each pair header has a `Text ⟷ Raster` toggle (`pairMode: Map<number, 'text' | 'raster'>` in the
store, default `'text'`; default `'raster'` automatically when either side of the pair has zero
extractable words — R5 fallback). Toggling to raster lazily triggers §10 for that pair only.

---

## 10. `pdf-engine/src/rasterCompare.ts` — pixel compare

### 10.1 Signature & result

```ts
export interface RasterCompareOptions {
  targetWidth?: number;      // default 1200 (CSS px) — resolution of the comparison, not the display
  tolerance?: number;        // default 32: max per-channel delta (0–255) treated as "same"
  denoise?: boolean;         // default true: suppress isolated single-pixel mismatches (anti-aliasing noise)
  signal?: AbortSignal;
}

export interface RasterCompareResult {
  width: number; height: number;   // mask dimensions (device px of the comparison space)
  scale: number;                   // px per PDF point used for BOTH pages
  mismatched: number;              // mismatching pixel count (post-denoise)
  total: number;                   // width * height
  ratio: number;                   // mismatched / total
  mask: ImageData;                 // tinted overlay: mismatch → rgba(248,81,73,160), else fully transparent
}

export async function rasterComparePages(
  a: PDFDocumentProxy, aPage: number | null,    // null side ⇒ blank white page of the other side's size
  b: PDFDocumentProxy, bPage: number | null,
  opts?: RasterCompareOptions,
): Promise<RasterCompareResult>;
```

### 10.2 Alignment & scale assumptions (pinned)

- **Identical scale for both pages**: `scale = targetWidth / max(aWidthPts, bWidthPts)` — one
  scalar, applied to both, so equal-sized content produces pixel-identical rasters.
- **Top-left registration**: canvas is the union box
  `W = ceil(max(aW, bW) * scale)`, `H = ceil(max(aH, bH) * scale)`; each page renders anchored
  top-left on a white-filled canvas. Top-left (not bottom-left) because pages flow top-down —
  differing heights then diverge at the bottom, matching reading intuition.
- **No deskew, no sub-pixel registration, no content alignment** — this mode answers “do these
  pages rasterize identically?”, not “what moved where?”. A vertically shifted layout will light
  up everything below the shift; that is correct and documented in the UI (“Raster mode compares
  exact pixel positions”).
- Rotation: rendered via each page's intrinsic viewport rotation only (compare operates on source
  documents, not projects — there is no `PageRef.rotation` in a compare session).
- Different page sizes: the non-overlapping margin of the larger page compares content vs white →
  flagged mismatch iff content is present there (white-vs-white passes). Correct by construction.

### 10.3 Pipeline pseudo-code

```
rasterComparePages:
  aVp ← a?.getPage(aPage+1).getViewport({scale: 1});  same for b   # null side → size of other side
  scale ← (opts.targetWidth ?? 1200) / max(aVp.width, bVp.width)
  W ← ceil(max(aVp.width, bVp.width) * scale);  H ← ceil(max(aVp.height, bVp.height) * scale)

  imgA ← renderToImageData(a, aPage, scale, W, H)      # OffscreenCanvas(W,H): fill white,
  imgB ← renderToImageData(b, bPage, scale, W, H)      # page.render({canvasContext, viewport(scale)}),
                                                       # anchored top-left; null page ⇒ plain white
  return pixelDelta(imgA, imgB, opts)                  # §10.4 — pure function, worker-offloadable
```

### 10.4 Pixel delta + mask (pure, unit-testable on synthetic `ImageData`)

```
pixelDelta(imgA: ImageData, imgB: ImageData, {tolerance=32, denoise=true, signal}) -> RasterCompareResult:
  assert imgA.width === imgB.width && imgA.height === imgB.height
  A ← imgA.data; B ← imgB.data                        # Uint8ClampedArray RGBA
  n ← width * height
  raw ← Uint8Array(n)                                  # 1 = mismatch
  mismatched ← 0
  for i in 0..n-1:                                     # maybeYield every 65_536 px (§0.4)
      o ← i * 4
      d ← max(|A[o]-B[o]|, |A[o+1]-B[o+1]|, |A[o+2]-B[o+2]|)   # alpha ignored: both canvases opaque white-backed
      if d > tolerance: raw[i] ← 1

  if denoise:                                          # single 4-neighbour erosion pass:
      keep raw[i] only if ≥ 1 of its 4-neighbours is also 1   # kills isolated AA speckles,
                                                              # preserves any real 2px+ feature
  mask ← new ImageData(width, height)                  # zero-initialised = fully transparent
  for i where kept:
      mask.data[i*4..] ← [248, 81, 73, 160];  mismatched++
  return { width, height, scale, mismatched, total: n, ratio: mismatched/n, mask }
```

`pixelDelta` is exported separately for the pinned unit test (“pixel-delta on synthetic
ImageData: threshold, mask coords”) — it takes plain `ImageData` and touches no pdf.js.

### 10.5 Display

The pair's raster view renders page B's raster (or A's for a deleted page) as the base image with
the `mask` composited on top via `putImageData` on an overlay canvas (`pointer-events: none`).
Header shows `ratio` as “{0.00}% of pixels differ”. The Stage 6 acceptance case — a moved image
that text mode misses — lights up as two mask blobs (old and new location).

---

## 11. Compare performance & lifecycle

### 11.1 Computation strategy (pinned)

- **Text diff: eager-but-incremental.** The counts summary and stop list need all pairs, so
  `computeTextDiff` starts immediately after the grant, processing pairs in order with
  `onPairDone` streaming results into the store (`PagePair.status: 'pending' → 'ready'`); the UI
  renders pairs as they land, header counts tick up, a progress bar shows `pairsDone/total`.
  Word extraction per (side, page) is cached (§8.7).
- **Raster: lazy per pair.** Computed only when a pair is toggled to raster mode (or auto-raster
  per §9.4), cached in an LRU (`Map<pairIndex, RasterCompareResult>`, cap 12 pairs ≈ ~70 MB at
  1200 px — evict least-recently-viewed; recompute on re-visit is acceptable).

### 11.2 Web Worker offload (optional, seam pinned)

- `pixelDelta` (§10.4) runs in a plain worker when available:
  `apps/web/src/features/compare/compare.worker.ts` receives
  `{aBuf, bBuf, width, height, tolerance, denoise}` with **transferred** `ArrayBuffer`s (zero
  copy) and returns `{maskBuf, mismatched}` transferred back. Main-thread fallback is the same
  function (pdf-engine export) — the worker is a deployment of the pure function, not a fork of
  it.
- jsdiff on very large page texts (> 20k chars/side) may also route through the same worker
  (`{kind:'diff', aText, bText}` → serialized parts). v1 ships the seam
  (`runInWorkerOrInline(task)`) with inline default; enabling the worker path is a flag flip, not
  a refactor.
- pdf.js rendering stays on the main thread (pdf.js already delegates parsing to its own worker;
  canvas rendering with OffscreenCanvas-in-worker is a bigger lift than v1 needs).

### 11.3 Cancellation

The compare store owns one `AbortController` per compare session. Navigating away (route change /
new setup / dialog close) calls `abort()`:

- `computeTextDiff` checks the signal between pairs (and extraction awaits reject) →
  `ExportError('CANCELLED')` swallowed by the store.
- In-flight raster jobs check per pixel-chunk; worker jobs are terminated via
  `worker.postMessage({kind:'cancel'})` + hard `terminate()` after 250 ms.
- Cached `PDFDocumentProxy`s from local files are destroyed (`pdf.destroy()`) when the session
  ends; project-document proxies belong to the registry and are left alone.
- The consumed `comparison` unit is spent regardless (same policy as export E8).

---

## 12. Acceptance criteria & test alignment

Mapping to foundation Stage 5/6 acceptance criteria and the §8 named-test checklist. All unit
tests live beside sources (`*.test.ts`); e2e in `apps/web/e2e/`.

| Foundation requirement | Where satisfied | Test (layer) |
|---|---|---|
| S5: annotations vector-crisp at 800% zoom, correct order/rotation | §1.2 copy loop, §1.3 setRotation, §1.5 vector ops | **exports** (unit, Node): run `exportPdf` on a fixture project (reordered + rotated + one of each tool), reload output with pdf-lib; assert page count/order, `/Rotate` values, content streams contain stroke/fill ops (no XObject images except the signature PNG) |
| S5: working clicked links — original + URL region | §1.6 append-only `/Annots`, §1.5.6 | exports (unit): output page has ≥ 2 `/Link` annots — the copied original and ours with `/A /S /URI` and the exact URL; e2e clicks are out of scope (external viewer), presence+action asserted structurally |
| S5: comment annotation with content | §1.5.5 | exports (unit): `/Text` annot with `Contents`, `T` = author, `F` = 4 |
| S5: metadata written | §1.7 | exports (unit): `getTitle()/getAuthor()/getSubject()/getKeywords()` round-trip |
| S5: signature intact (PNG + drawn) | §1.5.7 / §1.5.1 | exports (unit): one embedded PNG XObject (deduped across 2 placements); drawn signature emits path ops |
| S5: DOCX contains selected pages' text | §2 | exports (unit): `exportDocx` on text fixture → unzip blob, assert expected text per page and `pageBreakBefore` count = pages − 1; placeholder for empty page (E4) |
| S5: selection remap | §0.2 | unit: `planSelection` drops/rebinds annotations correctly |
| S5: rotation reconciliation | §1.3 | unit: annotation drawn on a 90°-PageRef page lands at unchanged content coords with page `/Rotate` = (src+90) % 360 |
| S5: free user's 6th export blocked server-side, surfaced client-side | §4.2 | integration (S1-owned, foundation): consume 'export' cap → 403 on 6th; e2e: dialog shows upsell on 403 |
| S5: export triggers download of valid PDF; reopen continues editing | §3.1, §4 | e2e (exports): generate → download event → file parses with pdf-lib |
| S5 capstone: **end-to-end subscription gating** | §4.2 grant flow | e2e (S1→S5): register → burn 5 free exports → 6th shows upsell → checkout via `STRIPE_FAKE` → webhook → UI Premium → export succeeds, no grant denial |
| S6: range parser | §6.2 | unit: grammar matrix — `"1-5,8"`, `" 1 - 5 , 8 "`, `"5-2"` REVERSED, `"0"`/`"999"` OUT_OF_BOUNDS, `""` EMPTY, `"1-"`/`"a"` SYNTAX, duplicate collapse, order preservation |
| S6: exact insert/delete counts on fixture pair | §8.3/§8.6 | unit (textDiff): fixture strings → counts {added, removed, changed} exact; hunk boundaries (startChar/endChar, word ranges); whitespace-only-change stability (zero hunks) |
| S6: span→rect overlays | §8.5 | unit: synthetic PageWords → spanToSide rects merged per line, within page box |
| S6: next/prev walks every hunk in order | §9.2 stops | e2e (compare flow): fixture pair, click Next through all stops, order asserted |
| S6: back restores previously viewed diff + scroll | §9.3 | unit: `NavigationHistory<{pairIndex,hunkIndex}>` push/back/forward/truncate (**navigation history** reuse test); e2e: back/forward across diff results restores active hunk + scroll |
| S6: pixel delta + mask | §10.4 | unit: synthetic ImageData pairs — identical → 0; single differing block → exact mask coords; sub-tolerance noise → 0; denoise kills isolated px |
| S6: raster catches moved image text-diff misses | §10 | e2e: fixture pair with relocated image — text mode 0 hunks, raster toggle shows nonzero ratio + visible mask |
| S6: free user's 4th comparison blocked | §6.4 | integration (foundation): consume 'comparison' cap; e2e: upsell rendering |
| S6: per-page toggle text/raster | §9.4 | e2e: mode toggle switches overlay |
| Cancellation / responsiveness | §0.4, §11.3 | unit: abort mid-`computeTextDiff` rejects CANCELLED, no store writes after abort |

New fixtures required (extend `apps/api/test/fixtures/make-pdfs.ts`, foundation §9.2):
Stage 6 text pair is already pinned; add (a) a pair with a relocated image XObject (raster test),
(b) a Stage 5 export fixture with an original link annotation on a source page (E7), (c) a
2-source project fixture (primary + merged) for the registry/copyPages path.

---

## 13. AMENDMENTS / CONFLICTS WITH FOUNDATION

| # | Item | Type | Resolution needed |
|---|---|---|---|
| A1 | **Document numbering collision.** Foundation §3 / closing note names downstream specs `01-frontend-pdf-engine.md` and `02-billing-ops.md`; this file occupies `02-export-compare.md`. | Editorial conflict | Amend foundation's doc list to: `01-frontend-pdf-engine.md`, `02-export-compare.md`, `03-billing-ops.md` (or renumber this file). Content conflicts: none — this spec covers Stage 5/6 depth the foundation delegates downstream. |
| A2 | **Rect hollow-vs-filled has no discriminator** in the canonical `AnnotationSchema` (§5.2): `content` is pinned `null` for `rect`, and no fill flag exists, yet Stage 3/5 deliverables say “rect hollow/filled”. | Genuine schema gap | Proposed amendment: add `fill: z.boolean().optional()` to `AnnotationSchema` (meaningful for `rect` only; absent ⇒ `false` = hollow). Backwards compatible (Zod optional; existing payloads unchanged; `schema_version` stays 1). §1.5.3 assumes this field. |
| A3 | **New file `pdf-engine/src/pageRange.ts`** for the range parser (§6.2), reused by the export dialog. Foundation §3 enumerates pdf-engine files without it (its Stage 6 tests do name a “range parser”). | Additive file | Record as an additive amendment to the §3 tree. Alternative (parser inside `textDiff.ts`) rejected: export dialog would then import textDiff for a string utility. |
| A4 | **Grant-before-engine burns a unit on engine failure/cancel** (§4.2, E3, E8, §11.3). Foundation pins grant-before-pdf-lib (§7.2) and has no refund endpoint. | Clarification, no conflict | Accepted and documented here; consistent with the R1 honest-boundary stance. Retry-after-engine-failure reuses the held grant within the dialog session (E3) to soften the edge. |
| A5 | **Export/compare require a session** (consume is `session+csrf`), so anonymous in-memory use (P2) ends at the export/compare gate with a sign-in prompt (§4.2 step 3c). | Clarification, no conflict | Matches P2 (“nothing leaves the browser until Save”) + §7 metering; foundation never promises anonymous export. Stated here so UX copy is consistent. |
| A6 | **`NavigationHistory` must be generic** (`NavigationHistory<T>`), instantiated as `{page}` (viewer) and `{pairIndex, hunkIndex}` (compare §9.3). Foundation already says Stage 6 reuses it with those entries. | Clarification | `01-frontend-pdf-engine.md` must define `history.ts` generically; flagged so the two downstream specs don't drift. |
| A7 | **Word-rect approximation** (§8.2): proportional-width splitting of pdf.js text items is inexact for exotic glyph metrics. | Documented limitation | Falls under foundation R5; raster mode is the designed fallback. No foundation change. |

---

*End of 02-export-compare. Conforms to 00-foundation §3/§4.5/§4.6/§5.2/§5.2.1/§7 except as
amended above. Implementation order recommendation: §1 (exportPdf) → §4 (dialog+grant) → §2/§3 →
§6.2 (parser, shared) → §8 → §9 → §10 → §11.*
