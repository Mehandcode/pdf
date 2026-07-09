// pixelOps.ts (WS3) — pure, framework-free pixel operations on RGBA buffers. Node-unit-testable
// (no canvas). `applyRedactionFill` is the load-bearing DESTRUCTION primitive: it overwrites the
// pixels under a redaction region in the composed page's bitmap so nothing underneath survives the
// re-encode. `boxBlur` is the non-destructive obscuring used by the (honest) blur overlay.

// Reuse the structural ImageData subset already defined by rasterCompare (avoids a duplicate
// barrel export and keeps one canonical shape across the raster helpers).
import type { ImageDataLike } from './rasterCompare';

/** Axis-aligned rect in PIXEL space (top-left origin, y-down — canvas convention). */
export interface PxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!m) throw new Error(`Invalid hex color: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/**
 * Overwrite every pixel inside each rect with the opaque fill color. Rects are clamped to the image
 * bounds. Mutates and returns `img` — the redaction is physically destructive.
 */
export function applyRedactionFill(img: ImageDataLike, rects: readonly PxRect[], hex: string): ImageDataLike {
  const [r, g, b] = hexToRgb(hex);
  const { width, height, data } = img;
  for (const rect of rects) {
    const x0 = Math.max(0, Math.floor(rect.x));
    const y0 = Math.max(0, Math.floor(rect.y));
    const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
    const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
  }
  return img;
}

function blurAxis(
  src: Uint8ClampedArray | Uint8Array,
  dst: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  radius: number,
  horizontal: boolean,
): void {
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  for (let a = 0; a < outer; a++) {
    for (let bIdx = 0; bIdx < inner; bIdx++) {
      let rs = 0;
      let gs = 0;
      let bs = 0;
      let as = 0;
      let n = 0;
      for (let d = -radius; d <= radius; d++) {
        const bb = bIdx + d;
        if (bb < 0 || bb >= inner) continue;
        const x = horizontal ? bb : a;
        const y = horizontal ? a : bb;
        const i = (y * width + x) * 4;
        rs += src[i];
        gs += src[i + 1];
        bs += src[i + 2];
        as += src[i + 3];
        n += 1;
      }
      const x = horizontal ? bIdx : a;
      const y = horizontal ? a : bIdx;
      const o = (y * width + x) * 4;
      dst[o] = rs / n;
      dst[o + 1] = gs / n;
      dst[o + 2] = bs / n;
      dst[o + 3] = as / n;
    }
  }
}

/**
 * Rotate an RGBA buffer by a quarter-turn multiple, CLOCKWISE, returning a new buffer (input
 * untouched; deg 0 returns the input as-is). WS3 export-bake use: a PageRasterizer bitmap is
 * rendered with the page's /Rotate baked in (raw content rotated `r`° CW); a crop of it must be
 * rotated (360−r)° CW back to the raw frame before being drawn onto the still-vector page, whose
 * own /Rotate re-applies the display rotation at view time.
 */
export function rotateImageData(img: ImageDataLike, deg: 0 | 90 | 180 | 270): ImageDataLike {
  if (deg === 0) return img;
  const { width: w, height: h, data } = img;
  const outW = deg === 180 ? w : h;
  const outH = deg === 180 ? h : w;
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      // Source pixel for each output pixel (inverse mapping of a CW rotation):
      //   90:  (ix, iy) = (oy, h - 1 - ox)
      //   180: (ix, iy) = (w - 1 - ox, h - 1 - oy)
      //   270: (ix, iy) = (w - 1 - oy, ox)
      const ix = deg === 90 ? oy : deg === 180 ? w - 1 - ox : w - 1 - oy;
      const iy = deg === 90 ? h - 1 - ox : deg === 180 ? h - 1 - oy : ox;
      const si = (iy * w + ix) * 4;
      const di = (oy * outW + ox) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = data[si + 3];
    }
  }
  return { data: out, width: outW, height: outH };
}

/** Separable box blur (horizontal then vertical). radius <= 0 is the identity. Mutates `img`. */
export function boxBlur(img: ImageDataLike, radius: number): ImageDataLike {
  if (radius <= 0) return img;
  const { width, height, data } = img;
  const tmp = new Uint8ClampedArray(data.length);
  blurAxis(data, tmp, width, height, radius, true);
  blurAxis(tmp, data, width, height, radius, false);
  return img;
}
