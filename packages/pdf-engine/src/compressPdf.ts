// compressPdf.ts (WS3 Task 5) — shrink a PDF while being honest about the trade-off.
//
// Tidy (lossless) mode lives here: reload + strip metadata bloat + re-serialize with object
// streams. It keeps all text selectable. Honest by design: pdf-lib cannot generically downsample
// already-embedded images, so Tidy is modest — the big wins come from Aggressive on scanned/
// image-heavy PDFs.
//
// Aggressive mode also lives here (the pure, Node-testable half): it rasterizes every page to a
// bitmap and re-embeds it as a JPEG, replacing all vector/text content — the browser supplies the
// rasterizer (pdf.js render, `renderPdfPageToImageData`) and the JPEG encoder
// (`imageDataToJpegBytes`, OffscreenCanvas); Node tests inject fakes for both.
import { PDFDocument } from 'pdf-lib';
import type { PageRasterizer } from './exportPdf';
import { imageDataToJpegBytes } from './rasterizePage';
import type { ImageDataLike } from './rasterCompare';
import { clampDpi } from './bakeGeometry';
import { createYieldState, maybeYield } from './yield';

export interface CompressResult {
  bytes: Uint8Array;
  beforeBytes: number;
  afterBytes: number;
}

/** Lossless "tidy" compress: strip metadata + re-serialize with object streams. Text preserved. */
export async function compressPdfTidy(input: Uint8Array): Promise<CompressResult> {
  const doc = await PDFDocument.load(input, { updateMetadata: false });
  // Strip metadata bloat (some producers embed large XMP / producer strings).
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setProducer('');
  doc.setCreator('');
  const bytes = await doc.save({ useObjectStreams: true });
  return { bytes, beforeBytes: input.length, afterBytes: bytes.length };
}

export interface AggressiveSizeEstimateInput {
  /** Per-page sizes in PDF points (rotation-irrelevant: only the width*height area matters). */
  pageSizesPt: { width: number; height: number }[];
  dpi: number;
  /** JPEG quality 0..1. */
  quality: number;
}

/** Per-page fixed cost: JPEG headers/quant tables + the PDF page/XObject dict overhead (~2 KB). */
const ESTIMATE_PAGE_OVERHEAD_BYTES = 2048;

/**
 * Rough, heuristic pre-run size estimate for `compressPdfAggressive` — deliberately does NOT run
 * any engine (that would defeat the point of a pre-run estimate). Per page:
 *   px  = (widthPt * dpi/72) * (heightPt * dpi/72)
 *   bpp = 0.4 + 1.6 * quality      // empirical JPEG bits-per-pixel band: ~0.4 (q~0) to ~2 (q=1)
 *   bytes = px * bpp / 8 + ~2 KB per-page overhead
 * Summed across pages, rounded once at the end. Real output varies a lot with content (flat scans
 * compress far better than photos) — callers must present this as approximate ("~X MB (rough)"),
 * never as a promise.
 */
export function estimateAggressiveSizeBytes({ pageSizesPt, dpi, quality }: AggressiveSizeEstimateInput): number {
  const bpp = 0.4 + 1.6 * quality;
  let total = 0;
  for (const { width, height } of pageSizesPt) {
    const px = ((width * dpi) / 72) * ((height * dpi) / 72);
    total += (px * bpp) / 8 + ESTIMATE_PAGE_OVERHEAD_BYTES;
  }
  return Math.round(total);
}

export interface CompressAggressiveOptions {
  /** Rasterization DPI, clamped to [150,300] (03-editor-expansion.md §4.4). Default 150. */
  dpi?: number;
  /** JPEG quality 0..1. Default 0.7. */
  quality?: number;
  /** Injectable page renderer — the browser passes `renderPdfPageToImageData`; Node tests inject a fake. */
  rasterize: PageRasterizer;
  /** Injectable JPEG encoder — defaults to the browser `imageDataToJpegBytes` (OffscreenCanvas). */
  encodeJpeg?: (img: ImageDataLike, quality: number) => Promise<Uint8Array>;
  onProgress?: (p: { done: number; total: number }) => void;
  signal?: AbortSignal;
}

/**
 * "Aggressive" compress: rasterize every page to a bitmap and re-embed it as a JPEG at `dpi`/
 * `quality`, discarding all vector/text content (§4.4). Destructive and NOT reversible — text is
 * no longer selectable. Each output page is sized to the rasterizer's rotation-aware visual
 * dimensions with `/Rotate 0` (the same "bake the rotation into the bitmap" convention as
 * exportPdf's redaction flatten), so the page looks identical regardless of source rotation.
 */
export async function compressPdfAggressive(input: Uint8Array, opts: CompressAggressiveOptions): Promise<Uint8Array> {
  const { rasterize, encodeJpeg = imageDataToJpegBytes, onProgress, signal } = opts;
  const dpi = clampDpi(opts.dpi ?? 150);
  const quality = opts.quality ?? 0.7;

  const src = await PDFDocument.load(input);
  const pageCount = src.getPageCount();
  const out = await PDFDocument.create();
  const yieldState = createYieldState();

  for (let i = 0; i < pageCount; i++) {
    const rendered = await rasterize(input, i, dpi);
    const jpegBytes = await encodeJpeg(rendered.img, quality);
    const embedded = await out.embedJpg(jpegBytes);
    const page = out.addPage([rendered.widthPt, rendered.heightPt]);
    page.drawImage(embedded, { x: 0, y: 0, width: rendered.widthPt, height: rendered.heightPt });
    onProgress?.({ done: i + 1, total: pageCount });
    await maybeYield(yieldState, signal);
  }

  return out.save({ useObjectStreams: true });
}
