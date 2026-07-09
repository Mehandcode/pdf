// rasterizePage.ts (WS3) — browser-only helpers that render a composed PDF page to a pixel buffer
// and back, for the redaction/blur export bake and aggressive compression. The pixel math
// (applyRedactionFill/boxBlur, cropImageData) is pure and unit-tested; the OffscreenCanvas + pdf.js
// rendering is exercised by the Playwright e2e (it cannot run in the Node test harness).
import { getDocument } from 'pdfjs-dist';
import { normalizePageRotation, type PageRotation } from './bakeGeometry';
import type { ImageDataLike } from './rasterCompare';

export interface RenderedPage {
  img: ImageDataLike;
  /** Rotation-aware visual page size in PDF points (matches pdf.js viewport at scale 1). */
  widthPt: number;
  heightPt: number;
  /** The EFFECTIVE rotation actually baked into `img` — the source page's own /Rotate composed
   * with the caller-supplied `extraRotationDeg` (e.g. organizer `PageRef.rotation`), normalized to
   * 0|90|180|270. Consumers that need to invert bitmap-frame geometry back to the raw (unrotated)
   * page frame — e.g. `ocrGeometry.wordBoxToPdfRect` — need this to pick the right mapping. */
  rotation: PageRotation;
}

/**
 * Render one page of `pdfBytes` to an ImageData at `dpi` (browser-only: OffscreenCanvas + pdf.js).
 * `extraRotationDeg` composes with the page's own /Rotate (e.g. an organizer `PageRef.rotation`
 * that hasn't been baked into `pdfBytes`) so the bitmap is rendered at the full EFFECTIVE
 * rotation — this is what lets OCR see upright text for a page the user straightened in the
 * organizer, matching pdf.js's `getViewport({ rotation })` contract (an explicit `rotation`
 * REPLACES, not adds to, the page's default rotation, so the composition has to happen here).
 */
export async function renderPdfPageToImageData(
  pdfBytes: Uint8Array,
  pageIndex: number,
  dpi: number,
  extraRotationDeg = 0,
): Promise<RenderedPage> {
  const doc = await getDocument({ data: pdfBytes.slice() }).promise;
  try {
    const page = await doc.getPage(pageIndex + 1);
    const rotation = normalizePageRotation(page.rotate + extraRotationDeg);
    const scale = dpi / 72;
    const viewport = page.getViewport({ scale, rotation });
    const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('renderPdfPageToImageData: 2D context unavailable');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const vp1 = page.getViewport({ scale: 1, rotation });
    return { img, widthPt: vp1.width, heightPt: vp1.height, rotation };
  } finally {
    await doc.destroy();
  }
}

/** Encode an ImageData to PNG bytes (browser-only: OffscreenCanvas.convertToBlob). */
export async function imageDataToPngBytes(img: ImageDataLike): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('imageDataToPngBytes: 2D context unavailable');
  ctx.putImageData(img as ImageData, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Encode an ImageData to JPEG bytes at `quality` (browser-only). Used by aggressive compression. */
export async function imageDataToJpegBytes(img: ImageDataLike, quality: number): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('imageDataToJpegBytes: 2D context unavailable');
  ctx.putImageData(img as ImageData, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Pure: extract a sub-rectangle of an ImageData (clamped). Unit-tested. */
export function cropImageData(img: ImageDataLike, x: number, y: number, w: number, h: number): ImageDataLike {
  const x0 = Math.max(0, Math.min(img.width, x));
  const y0 = Math.max(0, Math.min(img.height, y));
  const x1 = Math.max(x0, Math.min(img.width, x + w));
  const y1 = Math.max(y0, Math.min(img.height, y + h));
  const cw = x1 - x0;
  const ch = y1 - y0;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let ry = 0; ry < ch; ry++) {
    for (let rx = 0; rx < cw; rx++) {
      const si = ((y0 + ry) * img.width + (x0 + rx)) * 4;
      const di = (ry * cw + rx) * 4;
      out[di] = img.data[si];
      out[di + 1] = img.data[si + 1];
      out[di + 2] = img.data[si + 2];
      out[di + 3] = img.data[si + 3];
    }
  }
  return { data: out, width: cw, height: ch };
}
