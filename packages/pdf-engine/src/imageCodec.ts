// imageCodec.ts (WS3 — Task 4) — re-encode an inserted image object's bytes at a lower quality
// and/or a capped longest-edge dimension, for the "Compress image" panel. `fitWithinMaxDim` is the
// pure sizing math (Node-tested below); `reencodeImage` is the browser-only decode/draw/encode
// pipeline (createImageBitmap + OffscreenCanvas, same pattern as rasterizePage.ts) and is not
// unit-tested in Node — it is exercised via the web panel's jsdom test with a mocked
// `createImageBitmap`/canvas, and manually/e2e for the real pixel pipeline.

/** Pure: fit `width`x`height` within a `maxDim`-long-edge box, preserving aspect ratio, never
 * upscaling. `maxDim` omitted (or non-positive) passes dimensions through unchanged. */
export function fitWithinMaxDim(width: number, height: number, maxDim?: number): { width: number; height: number } {
  if (!maxDim || maxDim <= 0) return { width, height };
  const longest = Math.max(width, height);
  if (longest <= maxDim) return { width, height }; // no upscale
  const scale = maxDim / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export interface ReencodeOptions {
  /** pdf-lib cannot embed webp — callers that must export inserted images through pdf-lib should
   * restrict their UI to 'jpeg' (the web Compress-image panel does; the schema keeps 'webp' for
   * future image-document use, e.g. `image/webp` opened as a document rather than embedded). */
  format: 'jpeg' | 'webp';
  quality: number; // 0.1..1
  maxDim?: number; // longest-edge cap in px
}

export interface ReencodeResult {
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
}

/** Browser-only: decode `bytes` (any image/* the browser can decode), optionally downscale to
 * `maxDim`, and re-encode at `quality` as JPEG or WebP. */
export async function reencodeImage(bytes: Uint8Array, mime: string, opts: ReencodeOptions): Promise<ReencodeResult> {
  const blob = new Blob([bytes] as BlobPart[], { type: mime });
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = fitWithinMaxDim(bitmap.width, bitmap.height, opts.maxDim);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('reencodeImage: 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const outMime = opts.format === 'webp' ? 'image/webp' : 'image/jpeg';
    const outBlob = await canvas.convertToBlob({ type: outMime, quality: opts.quality });
    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    return { bytes: outBytes, mime: outMime, width, height };
  } finally {
    bitmap.close();
  }
}
