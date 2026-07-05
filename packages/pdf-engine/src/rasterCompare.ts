// rasterCompare.ts — same-scale render -> pixel delta mask (02-export-compare.md §10).
// `pixelDelta` is the pure, Node-testable core (synthetic ImageData in, mask out); the OffscreenCanvas
// rendering path is real-browser-only and implemented for correctness but not unit-tested here.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { createYieldState, maybeYield } from './yield';

export interface RasterCompareOptions {
  targetWidth?: number; // default 1200 (CSS px) — resolution of the comparison, not the display
  tolerance?: number; // default 32: max per-channel delta (0-255) treated as "same"
  denoise?: boolean; // default true: suppress isolated single-pixel mismatches (AA noise)
  signal?: AbortSignal;
}

export interface RasterCompareResult {
  width: number;
  height: number;
  scale: number; // px per PDF point used for BOTH pages
  mismatched: number;
  total: number;
  ratio: number;
  mask: ImageData; // tinted overlay: mismatch -> rgba(248,81,73,160), else fully transparent
}

/** Structural subset of the DOM `ImageData` this module needs — lets tests pass a plain object. */
export interface ImageDataLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function makeImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  // Uint8ClampedArray's TS type is generic over ArrayBufferLike; the `ImageData` constructor wants
  // the concrete-ArrayBuffer form. `data` is always a plain (non-shared) buffer at runtime.
  if (typeof ImageData !== 'undefined') return new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height);
  return { data, width, height, colorSpace: 'srgb' } as ImageData;
}

/**
 * Pure pixel-delta + mask (§10.4). Threshold per-channel (alpha ignored — both canvases are
 * opaque white-backed); optional single-pass 4-neighbour denoise; yields every 64k pixels (§0.4).
 */
export async function pixelDelta(
  imgA: ImageDataLike,
  imgB: ImageDataLike,
  opts: RasterCompareOptions = {},
): Promise<RasterCompareResult> {
  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    throw new Error('pixelDelta: image dimensions must match');
  }
  const { tolerance = 32, denoise = true, signal } = opts;
  const width = imgA.width;
  const height = imgA.height;
  const n = width * height;
  const A = imgA.data;
  const B = imgB.data;
  const raw = new Uint8Array(n);
  const yieldState = createYieldState();

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = Math.max(Math.abs(A[o] - B[o]), Math.abs(A[o + 1] - B[o + 1]), Math.abs(A[o + 2] - B[o + 2]));
    if (d > tolerance) raw[i] = 1;
    if (i % 65536 === 0) await maybeYield(yieldState, signal);
  }

  let kept = raw;
  if (denoise) {
    kept = new Uint8Array(n);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (!raw[idx]) continue;
        let neighbours = 0;
        if (x > 0 && raw[idx - 1]) neighbours++;
        if (x < width - 1 && raw[idx + 1]) neighbours++;
        if (y > 0 && raw[idx - width]) neighbours++;
        if (y < height - 1 && raw[idx + width]) neighbours++;
        if (neighbours >= 1) kept[idx] = 1;
      }
    }
  }

  const maskData = new Uint8ClampedArray(n * 4);
  let mismatched = 0;
  for (let i = 0; i < n; i++) {
    if (kept[i]) {
      const o = i * 4;
      maskData[o] = 248;
      maskData[o + 1] = 81;
      maskData[o + 2] = 73;
      maskData[o + 3] = 160;
      mismatched++;
    }
  }

  return {
    width,
    height,
    scale: 1,
    mismatched,
    total: n,
    ratio: n === 0 ? 0 : mismatched / n,
    mask: makeImageData(maskData, width, height),
  };
}

async function renderToImageData(
  pdf: PDFDocumentProxy | null,
  pageIndex: number | null,
  scale: number,
  width: number,
  height: number,
): Promise<ImageDataLike> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('rasterComparePages: 2D context unavailable');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, width, height);
  if (pdf && pageIndex !== null) {
    const page = await pdf.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale });
    await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
  }
  return ctx.getImageData(0, 0, width, height);
}

/**
 * Same-scale render of both pages -> pixel delta mask. Browser-runtime-only (OffscreenCanvas +
 * pdf.js rendering); the pure math it delegates to (`pixelDelta`) is unit-tested directly.
 */
export async function rasterComparePages(
  a: PDFDocumentProxy | null,
  aPage: number | null,
  b: PDFDocumentProxy | null,
  bPage: number | null,
  opts: RasterCompareOptions = {},
): Promise<RasterCompareResult> {
  const targetWidth = opts.targetWidth ?? 1200;

  const aVp = aPage !== null && a ? (await a.getPage(aPage + 1)).getViewport({ scale: 1 }) : null;
  const bVp = bPage !== null && b ? (await b.getPage(bPage + 1)).getViewport({ scale: 1 }) : null;

  const refWidth = Math.max(aVp?.width ?? 0, bVp?.width ?? 0) || targetWidth;
  const scale = targetWidth / refWidth;
  const width = Math.ceil(Math.max(aVp?.width ?? 0, bVp?.width ?? 0) * scale) || targetWidth;
  const height = Math.ceil(Math.max(aVp?.height ?? 0, bVp?.height ?? 0) * scale) || 1;

  const imgA = await renderToImageData(a, aPage, scale, width, height);
  const imgB = await renderToImageData(b, bPage, scale, width, height);
  const result = await pixelDelta(imgA, imgB, opts);
  return { ...result, scale };
}
