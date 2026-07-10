// exportPdf.ts — flattened vector PDF build (02-export-compare.md §1).
// Runs entirely client-side; pdf-lib is pure TS so this is Node-testable end-to-end (Blob is a
// Node >=18 global).
import {
  BlendMode,
  EncryptedPDFError,
  LineCapStyle,
  LineJoinStyle,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFPage,
  PDFString,
  StandardFonts,
  degrees,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingColor,
  stroke,
  type PDFFont,
  type PDFImage,
  type PDFRef,
} from 'pdf-lib';
import type { Annotation, BlurRegion, DocObject, ImageObject, PageRef, Pt, RedactionRegion, TextObject } from '@pdfsuite/shared';
import { boundsToPx, clampDpi, clampRectToPage, normalizePageRotation } from './bakeGeometry';
import { hexToRgb } from './color';
import type { DocumentRegistry } from './docSource';
import { ExportError } from './errors';
import { drawTextObject, type TextFontCtx } from './exportText';
import { planSelection } from './planSelection';
import { applyRedactionFill, boxBlur, rotateImageData } from './pixelOps';
import { pruneUnreachableObjects } from './pdfGc';
import { encodePng } from './pngEncode';
import { cropImageData, type RenderedPage } from './rasterizePage';
import { createYieldState, maybeYield } from './yield';

/** Injectable page-to-bitmap renderer (03-editor-expansion.md §4.3). The browser passes
 * `renderPdfPageToImageData` from `rasterizePage.ts`; Node tests inject a synthetic/fake one. */
export type PageRasterizer = (pdfBytes: Uint8Array, pageIndex: number, dpi: number) => Promise<RenderedPage>;

export interface DocMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

export interface ExportProgress {
  phase: 'load-sources' | 'copy-pages' | 'draw-objects' | 'draw-annotations' | 'bake-blur' | 'bake-redaction' | 'serialize';
  done: number;
  total: number;
}

/** Resolves inserted-image asset bytes by id (client-cached). WS2. */
export interface AssetSource {
  get(assetId: string): { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' } | undefined;
}

export interface ExportPdfInput {
  registry: DocumentRegistry;
  pages: PageRef[]; // full project order (foundation §4.5)
  annotations: Annotation[]; // foundation §5.2; page = index into pages[] (§4.6)
  objects?: DocObject[]; // WS2 — page objects (images); page = index into pages[]
  assets?: AssetSource; // WS2 — resolves image-object bytes; required iff objects reference assets
  docMetadata: DocMetadata;
  selection?: number[];
  /** WS3 — required iff blur/redaction objects are present in the export scope (else RASTERIZER_REQUIRED). */
  rasterize?: PageRasterizer;
  /** WS3 — DPI for the blur/redaction bake rasterization, clamped to [150,300], default 200. */
  redactionDpi?: number;
  onProgress?: (p: ExportProgress) => void;
  signal?: AbortSignal;
}

interface DrawCtx {
  doc: PDFDocument;
  pngCache: Map<string, PDFImage>;
  imageCache: Map<string, PDFImage>; // WS2 — inserted-image objects keyed by asset id
  extGStateCache: WeakMap<PDFPage, Map<string, PDFName>>;
  textFontCache: TextFontCtx['cache']; // WS4 — one embedded PDFFont per StandardFonts key, whole export
}

function makeDrawCtx(doc: PDFDocument): DrawCtx {
  return { doc, pngCache: new Map(), imageCache: new Map(), extGStateCache: new WeakMap(), textFontCache: new Map() };
}

/** Draw an inserted image object (below annotations), rotated clockwise about its center. */
async function drawImageObject(page: PDFPage, o: ImageObject, assets: AssetSource, ctx: DrawCtx): Promise<void> {
  const key = o.processedAssetId ?? o.asset.assetId;
  let img = ctx.imageCache.get(key);
  if (!img) {
    const resolved = assets.get(key);
    if (!resolved) throw new ExportError('UNKNOWN_ASSET', `No bytes for asset ${key}`);
    img = resolved.mime === 'image/png' ? await ctx.doc.embedPng(resolved.bytes) : await ctx.doc.embedJpg(resolved.bytes);
    ctx.imageCache.set(key, img);
  }
  const b = o.bounds;
  if (!o.rotation) {
    page.drawImage(img, { x: b.x, y: b.y, width: b.width, height: b.height, opacity: o.opacity });
    return;
  }
  // pdf-lib rotates about the draw origin (x,y); shift the origin so rotation is about the object
  // center. Our rotation is clockwise degrees; pdf-lib positive degrees are counter-clockwise.
  const rad = (-o.rotation * Math.PI) / 180;
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const rx = -b.width / 2;
  const ry = -b.height / 2;
  const ox = cx + (rx * Math.cos(rad) - ry * Math.sin(rad));
  const oy = cy + (rx * Math.sin(rad) + ry * Math.cos(rad));
  page.drawImage(img, { x: ox, y: oy, width: b.width, height: b.height, rotate: degrees(-o.rotation), opacity: o.opacity });
}

function unique<T>(arr: readonly T[]): T[] {
  return Array.from(new Set(arr));
}

function dataUriToBytes(dataUri: string): Uint8Array {
  const base64 = dataUri.slice(dataUri.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function ensureExtGState(page: PDFPage, o: { CA: number; BM: 'Normal' | 'Multiply' }, ctx: DrawCtx): PDFName {
  let cache = ctx.extGStateCache.get(page);
  if (!cache) {
    cache = new Map();
    ctx.extGStateCache.set(page, cache);
  }
  const key = `${o.CA}/${o.BM}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const dict = page.doc.context.obj({ Type: 'ExtGState', CA: o.CA, ca: o.CA, BM: o.BM });
  const ref = page.doc.context.register(dict);
  const name = page.node.newExtGState('GS', ref);
  cache.set(key, name);
  return name;
}

interface StrokeOpts {
  color: string;
  width: number;
  opacity: number;
  blendMode?: 'Normal' | 'Multiply';
}

function drawPolyline(page: PDFPage, points: readonly Pt[], o: StrokeOpts, ctx: DrawCtx): void {
  const gsName = ensureExtGState(page, { CA: o.opacity, BM: o.blendMode ?? 'Normal' }, ctx);
  const { r, g, b } = hexToRgb(o.color);
  page.pushOperators(
    pushGraphicsState(),
    setGraphicsState(gsName),
    setStrokingColor(rgb(r, g, b)),
    setLineWidth(o.width),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
    moveTo(points[0].x, points[0].y),
    ...points.slice(1).map((p) => lineTo(p.x, p.y)),
    stroke(),
    popGraphicsState(),
  );
}

function ptsOf(a: Annotation): Pt[] {
  if (a.pointsOrBounds.type !== 'points') throw new Error(`Expected points geometry for tool ${a.tool}`);
  return a.pointsOrBounds.points;
}

function drawRect(page: PDFPage, a: Annotation): void {
  if (a.pointsOrBounds.type !== 'bounds') throw new Error('rect requires bounds geometry');
  const b = a.pointsOrBounds;
  const { r, g, b: bl } = hexToRgb(a.color);
  const filled = a.fill === true;
  page.drawRectangle({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    borderColor: rgb(r, g, bl),
    borderWidth: a.thickness,
    color: filled ? rgb(r, g, bl) : undefined,
    opacity: a.opacity,
    borderOpacity: a.opacity,
  });
}

function drawQuadFills(page: PDFPage, a: Annotation): void {
  if (a.pointsOrBounds.type !== 'quads') throw new Error('text-highlight requires quads geometry');
  const { r, g, b } = hexToRgb(a.color);
  for (const q of a.pointsOrBounds.rects) {
    page.drawRectangle({
      x: q.x,
      y: q.y,
      width: q.width,
      height: q.height,
      color: rgb(r, g, b),
      opacity: a.opacity,
      blendMode: BlendMode.Multiply,
    });
  }
}

function drawQuadRule(page: PDFPage, a: Annotation, kind: 'underline' | 'strikeout'): void {
  if (a.pointsOrBounds.type !== 'quads') throw new Error(`${a.tool} requires quads geometry`);
  const { r, g, b } = hexToRgb(a.color);
  for (const q of a.pointsOrBounds.rects) {
    const w = a.thickness > 0 ? a.thickness : Math.max(0.75, q.height * 0.06);
    const y = kind === 'underline' ? q.y + w / 2 : q.y + q.height * 0.5;
    page.drawLine({
      start: { x: q.x, y },
      end: { x: q.x + q.width, y },
      thickness: w,
      color: rgb(r, g, b),
      opacity: a.opacity,
    });
  }
}

function appendToAnnots(page: PDFPage, ref: PDFRef): void {
  const existing = page.node.Annots();
  if (existing) {
    existing.push(ref);
    return;
  }
  const arr = page.doc.context.obj([ref]);
  page.node.set(PDFName.of('Annots'), arr);
}

function appendCommentAnnot(doc: PDFDocument, page: PDFPage, a: Annotation): void {
  if (a.pointsOrBounds.type !== 'bounds') throw new Error('comment requires bounds geometry');
  const b = a.pointsOrBounds;
  const { r, g, b: bl } = hexToRgb(a.color);
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [b.x, b.y, b.x + b.width, b.y + b.height],
    Contents: PDFHexString.fromText(a.content ?? ''),
    T: PDFHexString.fromText(a.author),
    M: PDFString.fromDate(new Date(a.timestamp)),
    C: [r, g, bl],
    Name: 'Comment',
    Open: false,
    F: 4,
  });
  appendToAnnots(page, doc.context.register(annot));
}

function appendLinkAnnot(doc: PDFDocument, page: PDFPage, a: Annotation): void {
  if (a.pointsOrBounds.type !== 'bounds') throw new Error('link requires bounds geometry');
  const b = a.pointsOrBounds;
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [b.x, b.y, b.x + b.width, b.y + b.height],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(a.content ?? '') },
    F: 4,
  });
  appendToAnnots(page, doc.context.register(annot));
}

async function drawUploadedSignature(page: PDFPage, a: Annotation, ctx: DrawCtx): Promise<void> {
  if (a.pointsOrBounds.type !== 'bounds') throw new Error('uploaded signature requires bounds geometry');
  const dataUri = a.content ?? '';
  let img = ctx.pngCache.get(dataUri);
  if (!img) {
    const pngBytes = dataUriToBytes(dataUri);
    img = await ctx.doc.embedPng(pngBytes);
    ctx.pngCache.set(dataUri, img);
  }
  const b = a.pointsOrBounds;
  page.drawImage(img, { x: b.x, y: b.y, width: b.width, height: b.height, opacity: a.opacity });
}

async function drawAnnotation(doc: PDFDocument, page: PDFPage, a: Annotation, ctx: DrawCtx): Promise<void> {
  switch (a.tool) {
    case 'pen':
      drawPolyline(page, ptsOf(a), { color: a.color, width: a.thickness, opacity: a.opacity }, ctx);
      return;
    case 'line':
      drawPolyline(page, ptsOf(a), { color: a.color, width: a.thickness, opacity: a.opacity }, ctx);
      return;
    case 'highlighter':
      drawPolyline(
        page,
        ptsOf(a),
        { color: a.color, width: a.thickness, opacity: a.opacity, blendMode: 'Multiply' },
        ctx,
      );
      return;
    case 'rect':
      drawRect(page, a);
      return;
    case 'text-highlight':
      drawQuadFills(page, a);
      return;
    case 'text-underline':
      drawQuadRule(page, a, 'underline');
      return;
    case 'text-strikeout':
      drawQuadRule(page, a, 'strikeout');
      return;
    case 'comment':
      appendCommentAnnot(doc, page, a);
      return;
    case 'link':
      appendLinkAnnot(doc, page, a);
      return;
    case 'signature':
      if (a.pointsOrBounds.type === 'points') {
        drawPolyline(page, ptsOf(a), { color: a.color, width: a.thickness, opacity: a.opacity }, ctx);
        return;
      }
      await drawUploadedSignature(page, a, ctx);
      return;
    default:
      return;
  }
}

function writeDocMetadata(doc: PDFDocument, m: DocMetadata): void {
  if (m.title) doc.setTitle(m.title);
  if (m.author) doc.setAuthor(m.author);
  if (m.subject) doc.setSubject(m.subject);
  if (m.keywords) doc.setKeywords(m.keywords.split(/[,;]\s*/).filter(Boolean));
  doc.setProducer('PDFSuite');
  doc.setCreator('PDFSuite');
  doc.setModificationDate(new Date());
}

export async function exportPdf(input: ExportPdfInput): Promise<Blob> {
  const { registry, pages, annotations, objects = [], assets, docMetadata, selection, rasterize, redactionDpi, onProgress, signal } =
    input;
  const plan = planSelection(pages, annotations, selection, objects);
  const yieldState = createYieldState();

  // -- WS3 fail-fast: blur/redaction objects require an injected rasterizer -----------------
  const scopedTypes = new Set<DocObject['type']>();
  for (const list of plan.objectsByOutputIndex.values()) for (const o of list) scopedTypes.add(o.type);
  if ((scopedTypes.has('blur') || scopedTypes.has('redaction')) && !rasterize) {
    throw new ExportError('RASTERIZER_REQUIRED', 'Blur/redaction objects are in scope but no PageRasterizer was provided');
  }

  // -- phase load-sources --------------------------------------------------
  const neededDocIds = unique(plan.orderedRefs.map((r) => r.ref.documentId));
  const srcLib = new Map<string, PDFDocument>();
  for (let i = 0; i < neededDocIds.length; i++) {
    const docId = neededDocIds[i];
    const source = registry.get(docId);
    let src: PDFDocument;
    try {
      src = await PDFDocument.load(source.bytes);
    } catch (e) {
      throw new ExportError(e instanceof EncryptedPDFError ? 'SOURCE_ENCRYPTED' : 'SOURCE_PARSE_FAILED');
    }
    srcLib.set(docId, src);
    onProgress?.({ phase: 'load-sources', done: i + 1, total: neededDocIds.length });
    await maybeYield(yieldState, signal);
  }

  const out = await PDFDocument.create();

  // -- phase copy-pages -----------------------------------------------------
  // Batch-copy per source with UNIQUE indices (one PDFObjectCopier per copyPages call). Duplicate
  // PageRefs to the same (docId, srcIdx) get an INDEPENDENT page dict via a fresh copyPages call.
  const copied = new Map<string, PDFPage[]>();
  for (const docId of neededDocIds) {
    const occurrences = plan.orderedRefs.filter((r) => r.ref.documentId === docId);
    const uniqueIdx = unique(occurrences.map((r) => r.ref.sourcePageIndex));
    const src = srcLib.get(docId)!;
    const firstCopies = await out.copyPages(src, uniqueIdx);
    uniqueIdx.forEach((srcIdx, k) => copied.set(`${docId}#${srcIdx}`, [firstCopies[k]]));

    const seenCount = new Map<number, number>();
    for (const occ of occurrences) {
      const srcIdx = occ.ref.sourcePageIndex;
      const n = seenCount.get(srcIdx) ?? 0;
      seenCount.set(srcIdx, n + 1);
      if (n >= 1) {
        const [dup] = await out.copyPages(src, [srcIdx]);
        copied.get(`${docId}#${srcIdx}`)!.push(dup);
      }
    }
  }

  const outPages: PDFPage[] = [];
  for (let k = 0; k < plan.orderedRefs.length; k++) {
    const { ref } = plan.orderedRefs[k];
    const key = `${ref.documentId}#${ref.sourcePageIndex}`;
    const queue = copied.get(key)!;
    const page = queue.shift()!;
    out.addPage(page);
    // -- rotation reconciliation (§1.3): setRotation only, never transform coordinates --
    const effective = ((page.getRotation().angle + ref.rotation) % 360 + 360) % 360;
    page.setRotation(degrees(effective));
    outPages.push(page);
    onProgress?.({ phase: 'copy-pages', done: k + 1, total: plan.orderedRefs.length });
    await maybeYield(yieldState, signal);
  }

  // -- draw phases (architect decision: SCREEN order is canonical) --------------------------
  // On screen the stack is ObjectLayer z2 (images, with blur overlays over them) < AnnotationLayer
  // z3 < EditLayer text z4. Export mirrors it exactly: (1) image objects, (2) the blur overlay
  // bake — so blur obscures only page content beneath it (source raster + inserted images), (3)
  // annotations, (4) manual/OCR text objects on top. Annotations and text stay SHARP above a blur,
  // and text sits above annotation marks, matching what the viewer shows. Redaction is untouched
  // by this ordering: its whole-page flatten (below) destroys every layer regardless.
  const ctx = makeDrawCtx(out);
  let objTotal = 0;
  for (const list of plan.objectsByOutputIndex.values())
    for (const o of list) if (o.type === 'image' || o.type === 'text') objTotal += 1;
  let objN = 0;

  // (1) image objects.
  for (let outIdx = 0; outIdx < outPages.length; outIdx++) {
    const page = outPages[outIdx];
    for (const o of plan.objectsByOutputIndex.get(outIdx) ?? []) {
      if (o.type !== 'image') continue;
      // Silent-skip is a data-loss bug (the user SEES the image in the viewer): a missing
      // registry or entry must fail the export loudly, same as drawImageObject's own
      // missing-bytes path.
      if (!assets) throw new ExportError('UNKNOWN_ASSET', `Image objects are in scope but no AssetSource was provided (asset ${o.asset.assetId})`);
      await drawImageObject(page, o as ImageObject, assets, ctx);
      objN += 1;
      onProgress?.({ phase: 'draw-objects', done: objN, total: objTotal });
      await maybeYield(yieldState, signal);
    }
  }

  // -- phase bake-blur (WS3, §4.3): non-destructive obscure, page stays vector -------------
  // Runs BEFORE annotations/text are drawn so the rasterized snapshot the blur samples (and
  // therefore the region it obscures) contains only what sits under the blur on screen.
  const blurPages: { outIdx: number; regions: BlurRegion[] }[] = [];
  for (let outIdx = 0; outIdx < outPages.length; outIdx++) {
    const regions = (plan.objectsByOutputIndex.get(outIdx) ?? []).filter((o): o is BlurRegion => o.type === 'blur');
    if (regions.length > 0) blurPages.push({ outIdx, regions });
  }
  if (blurPages.length > 0) {
    const dpi = clampDpi(redactionDpi);
    // One snapshot suffices for every qualifying page: blur draws onto page N don't change page M's
    // content stream, so rasterizing each page against this pre-bake snapshot is equivalent to (and
    // cheaper than) re-serializing per page.
    const snapshot = await out.save({ useObjectStreams: true });
    let done = 0;
    for (const { outIdx, regions } of blurPages) {
      const rendered = await rasterize!(snapshot, outIdx, dpi);
      const page = outPages[outIdx];
      // Effective page rotation is baked into the rendered bitmap by the pdf.js viewport; region
      // bounds stay in the raw (unrotated) frame. Unrotated page dims: swap rendered dims for 90/270.
      const rotation = normalizePageRotation(page.getRotation().angle);
      const swap = rotation === 90 || rotation === 270;
      const pageWpt = swap ? rendered.heightPt : rendered.widthPt;
      const pageHpt = swap ? rendered.widthPt : rendered.heightPt;
      for (const region of regions) {
        // Clamp in POINT space first so the crop (rendered frame) and the vector draw-back (raw
        // frame) describe exactly the same region regardless of rotation.
        const clamped = clampRectToPage(region.bounds, pageWpt, pageHpt);
        if (clamped.width <= 0 || clamped.height <= 0) continue;
        const rectPx = boundsToPx(clamped, pageWpt, pageHpt, rotation, dpi, rendered.img.width, rendered.img.height);
        if (rectPx.width <= 0 || rectPx.height <= 0) continue;
        const cropped = cropImageData(rendered.img, rectPx.x, rectPx.y, rectPx.width, rectPx.height);
        boxBlur(cropped, Math.round((region.radiusPt * dpi) / 72));
        // The crop is in RENDERED orientation (rotation baked in); rotate it back to the raw frame
        // before drawing — the page's own /Rotate re-applies the display rotation at view time.
        const rawFrame = rotateImageData(cropped, ((360 - rotation) % 360) as 0 | 90 | 180 | 270);
        const embedded = await out.embedPng(encodePng(rawFrame));
        // Draw back in the page's OWN (raw, unrotated) frame at the pt-space clamped region.
        page.drawImage(embedded, { x: clamped.x, y: clamped.y, width: clamped.width, height: clamped.height });
      }
      done += 1;
      onProgress?.({ phase: 'bake-blur', done, total: blurPages.length });
      await maybeYield(yieldState, signal);
    }
  }

  // (3) annotations — above the blur overlay, below text objects (screen z3).
  let annTotal = 0;
  for (const list of plan.annotationsByOutputIndex.values()) annTotal += list.length;
  let annN = 0;
  for (let outIdx = 0; outIdx < outPages.length; outIdx++) {
    const page = outPages[outIdx];
    for (const a of plan.annotationsByOutputIndex.get(outIdx) ?? []) {
      await drawAnnotation(out, page, a, ctx);
      annN += 1;
      onProgress?.({ phase: 'draw-annotations', done: annN, total: annTotal });
      await maybeYield(yieldState, signal);
    }
  }

  // (4) manual/OCR text objects — topmost (screen z4, EditLayer).
  for (let outIdx = 0; outIdx < outPages.length; outIdx++) {
    const page = outPages[outIdx];
    for (const o of plan.objectsByOutputIndex.get(outIdx) ?? []) {
      if (o.type !== 'text') continue;
      await drawTextObject(page, o as TextObject, { doc: ctx.doc, cache: ctx.textFontCache });
      objN += 1;
      onProgress?.({ phase: 'draw-objects', done: objN, total: objTotal });
      await maybeYield(yieldState, signal);
    }
  }

  // -- phase bake-redaction (WS3, §4.3): TRUE destruction, whole page flattens -------------
  const redactionPages: { outIdx: number; regions: RedactionRegion[] }[] = [];
  for (let outIdx = 0; outIdx < outPages.length; outIdx++) {
    const regions = (plan.objectsByOutputIndex.get(outIdx) ?? []).filter((o): o is RedactionRegion => o.type === 'redaction');
    if (regions.length > 0) redactionPages.push({ outIdx, regions });
  }
  if (redactionPages.length > 0) {
    const dpi = clampDpi(redactionDpi);
    // One post-blur snapshot for every qualifying page, for the same reason as bake-blur above.
    const snapshot = await out.save({ useObjectStreams: true });
    let labelFont: PDFFont | undefined;
    let done = 0;
    for (const { outIdx, regions } of redactionPages) {
      const rendered = await rasterize!(snapshot, outIdx, dpi);
      const scale = dpi / 72;
      // Rotation-aware bounds mapping: fills happen in the RENDERED frame (same frame as the
      // bitmap and the replacement page), while region bounds are stored in the raw frame.
      const rotation = normalizePageRotation(outPages[outIdx].getRotation().angle);
      const swap = rotation === 90 || rotation === 270;
      const pageWpt = swap ? rendered.heightPt : rendered.widthPt;
      const pageHpt = swap ? rendered.widthPt : rendered.heightPt;
      const rectsPx = regions.map((r) =>
        boundsToPx(r.bounds, pageWpt, pageHpt, rotation, dpi, rendered.img.width, rendered.img.height),
      );
      for (let i = 0; i < regions.length; i++) {
        if (rectsPx[i].width <= 0 || rectsPx[i].height <= 0) continue;
        applyRedactionFill(rendered.img, [rectsPx[i]], regions[i].fill);
      }
      const embedded = await out.embedPng(encodePng(rendered.img));

      // Replace the whole page with a single flattened image (Option C — redaction destroys the
      // ENTIRE page's vector/text content, not just the marked pixels).
      // DELIBERATE AMENDMENT (architect-approved): the replacement page is built at the RENDERED
      // orientation with Rotate=0 — i.e. a 90°-rotated 300x400 source page becomes a 400x300
      // Rotate=0 page containing the already-rotated full-page image. Visually identical to
      // preserving the original box+/Rotate, and the only choice consistent with the injected
      // `rasterize` contract, which always bakes the effective rotation into the bitmap. Do not
      // "fix" this to carry the original Rotate forward.
      out.removePage(outIdx);
      const newPage = out.insertPage(outIdx, [rendered.widthPt, rendered.heightPt]);
      newPage.drawImage(embedded, { x: 0, y: 0, width: rendered.widthPt, height: rendered.heightPt });
      outPages[outIdx] = newPage;

      for (let i = 0; i < regions.length; i++) {
        const label = regions[i].label;
        if (!label) continue;
        if (!labelFont) labelFont = await out.embedFont(StandardFonts.Helvetica);
        const rect = rectsPx[i];
        const size = Math.max(6, Math.min(18, rect.height / scale / 2));
        const textWidth = labelFont.widthOfTextAtSize(label, size);
        const cxPt = (rect.x + rect.width / 2) / scale;
        const cyPt = rendered.heightPt - (rect.y + rect.height / 2) / scale;
        // Label is drawn as TEXT on the replacement page (not baked into pixels) — white, standard font.
        newPage.drawText(label, { x: cxPt - textWidth / 2, y: cyPt - size * 0.35, size, font: labelFont, color: rgb(1, 1, 1) });
      }

      done += 1;
      onProgress?.({ phase: 'bake-redaction', done, total: redactionPages.length });
      await maybeYield(yieldState, signal);
    }
    // Mark-and-sweep GC (pdfGc.ts): pdf-lib's removePage only unlinks the Kids entry — the orphaned
    // pages' content streams/fonts/images remain registered and would otherwise still be serialized
    // into the output by save() (`enumerateIndirectObjects()` writes ALL registered objects, not
    // just reachable ones). This is what actually makes the redaction destructive at the byte level.
    pruneUnreachableObjects(out);
  }

  // -- metadata, then phase serialize --------------------------------
  writeDocMetadata(out, docMetadata);
  onProgress?.({ phase: 'serialize', done: 0, total: 1 });
  const bytes = await out.save({ useObjectStreams: true });
  onProgress?.({ phase: 'serialize', done: 1, total: 1 });
  // pdf-lib types `save()` as Uint8Array<ArrayBufferLike>; BlobPart wants the concrete-ArrayBuffer
  // form. The bytes are always a plain (non-shared) ArrayBuffer at runtime.
  return new Blob([bytes] as BlobPart[], { type: 'application/pdf' });
}
