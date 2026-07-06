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
  type PDFImage,
  type PDFRef,
} from 'pdf-lib';
import type { Annotation, DocObject, ImageObject, PageRef, Pt } from '@pdfsuite/shared';
import type { DocumentRegistry } from './docSource';
import { ExportError } from './errors';
import { planSelection } from './planSelection';
import { createYieldState, maybeYield } from './yield';

export interface DocMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

export interface ExportProgress {
  phase: 'load-sources' | 'copy-pages' | 'draw-annotations' | 'serialize';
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
  onProgress?: (p: ExportProgress) => void;
  signal?: AbortSignal;
}

interface DrawCtx {
  doc: PDFDocument;
  pngCache: Map<string, PDFImage>;
  imageCache: Map<string, PDFImage>; // WS2 — inserted-image objects keyed by asset id
  extGStateCache: WeakMap<PDFPage, Map<string, PDFName>>;
}

function makeDrawCtx(doc: PDFDocument): DrawCtx {
  return { doc, pngCache: new Map(), imageCache: new Map(), extGStateCache: new WeakMap() };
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

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!m) throw new Error(`Invalid color: ${hex}`);
  return { r: parseInt(m[1], 16) / 255, g: parseInt(m[2], 16) / 255, b: parseInt(m[3], 16) / 255 };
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
  const { registry, pages, annotations, objects = [], assets, docMetadata, selection, onProgress, signal } = input;
  const plan = planSelection(pages, annotations, selection, objects);
  const yieldState = createYieldState();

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

  // -- phase draw-annotations ------------------------------------------------
  const ctx = makeDrawCtx(out);
  let total = 0;
  for (const list of plan.annotationsByOutputIndex.values()) total += list.length;
  let n = 0;
  for (let outIdx = 0; outIdx < outPages.length; outIdx++) {
    const page = outPages[outIdx];
    // WS2: inserted image objects paint BELOW annotations (fixed draw order; WS3 redaction bakes last).
    if (assets) {
      for (const o of plan.objectsByOutputIndex.get(outIdx) ?? []) {
        if (o.type === 'image') await drawImageObject(page, o as ImageObject, assets, ctx);
        await maybeYield(yieldState, signal);
      }
    }
    const list = plan.annotationsByOutputIndex.get(outIdx) ?? [];
    for (const a of list) {
      await drawAnnotation(out, page, a, ctx);
      n += 1;
      onProgress?.({ phase: 'draw-annotations', done: n, total });
      await maybeYield(yieldState, signal);
    }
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
