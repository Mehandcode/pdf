// bakeGeometry.ts (WS3) — pure PDF-point -> rasterized-pixel coordinate transform shared by
// exportPdf's blur/redaction bake passes (03-editor-expansion.md §4.3). Pure + Node-unit-testable.
//
// NOTE (scope/limitation, matches the architecture's pinned formula verbatim): this transform is
// NOT rotation-compensating. It maps `bounds` (stored in the page's raw, Rotate=0-reference frame
// — same frame pdf-lib's own drawRectangle/drawImage use directly, per §5.2.1 "stored coordinates
// are never rotated") directly onto the RENDERED bitmap using the rendered page's OWN
// (rotation-aware) height. This is exact when the output page's effective rotation is 0 (the
// common case and the one exercised by the redaction-safety test suite). For a page with a
// nonzero effective rotation, the raw-frame region and the rotated rendered bitmap are in
// different frames and this formula will misplace the mark — a known gap flagged in the task
// report, not silently papered over here.
import type { PxRect } from './pixelOps';

export interface RectPtsLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Convert a PDF-point rect (lower-left origin) to a pixel rect (top-left origin, y-down) for a
 * page rendered at `dpi`, clamped to the bitmap bounds.
 * scale = dpi/72; xPx = x*scale; yPx = (renderedHeightPt - (y+height))*scale; wPx = width*scale;
 * hPx = height*scale.
 */
export function boundsToPx(
  bounds: RectPtsLike,
  renderedHeightPt: number,
  dpi: number,
  bitmapWidthPx: number,
  bitmapHeightPx: number,
): PxRect {
  const scale = dpi / 72;
  const xPx = bounds.x * scale;
  const yPx = (renderedHeightPt - (bounds.y + bounds.height)) * scale;
  const wPx = bounds.width * scale;
  const hPx = bounds.height * scale;

  // Pixel buffers need INTEGER extents — most DPI values (the 150-300 bake range included) aren't
  // multiples of 72, so xPx/yPx/wPx/hPx are fractional in the common case. Floor the start and
  // ceil the end (rather than rounding independently) so the pixel rect always fully COVERS the
  // fractional one — conservative in the direction that matters for redaction (better to overshoot
  // by <1px than leave a sliver of the marked content unfilled).
  const x0 = Math.max(0, Math.min(bitmapWidthPx, Math.floor(xPx)));
  const y0 = Math.max(0, Math.min(bitmapHeightPx, Math.floor(yPx)));
  const x1 = Math.max(x0, Math.min(bitmapWidthPx, Math.ceil(xPx + wPx)));
  const y1 = Math.max(y0, Math.min(bitmapHeightPx, Math.ceil(yPx + hPx)));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Clamp the export's rasterization DPI to [150, 300], defaulting to 200 (03-editor-expansion §4.3). */
export function clampDpi(dpi: number | undefined): number {
  return Math.min(300, Math.max(150, dpi ?? 200));
}
