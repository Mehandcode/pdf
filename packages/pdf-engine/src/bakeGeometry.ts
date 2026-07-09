// bakeGeometry.ts (WS3) — pure PDF-point -> rasterized-pixel coordinate transform shared by
// exportPdf's blur/redaction bake passes (03-editor-expansion.md §4.3). Pure + Node-unit-testable.
//
// ROTATION-AWARE: stored `bounds` live in the page's raw, Rotate=0-reference frame (§5.2.1 "stored
// coordinates are never rotated"), but the PageRasterizer contract renders through the pdf.js
// viewport, which BAKES the page's effective /Rotate into the bitmap. `boundsToPx` therefore takes
// the effective page rotation and applies the same mapping pdf.js's PageViewport uses, so the
// pixel rect always lands on the same pixels the viewer showed the mark over. The four per-rotation
// formulas below were verified EMPIRICALLY against pdf.js (viewport.convertToViewportPoint on a
// 300x400 page at every /Rotate) — see bakeGeometry.test.ts for the recorded vectors.
import type { PxRect } from './pixelOps';

export interface RectPtsLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Effective page rotation at render time (pdf.js viewport / PDF /Rotate), normalized. */
export type PageRotation = 0 | 90 | 180 | 270;

/** Normalize an arbitrary rotation angle (pdf-lib `page.getRotation().angle` may be any multiple
 * of 90, including negative) into the canonical 0|90|180|270. Non-multiples of 90 cannot occur in
 * a valid PDF /Rotate; coerce them to 0 defensively rather than throwing mid-export. */
export function normalizePageRotation(angle: number): PageRotation {
  const r = ((angle % 360) + 360) % 360;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

/**
 * Convert a PDF-point rect (RAW page frame, lower-left origin) to a pixel rect (top-left origin,
 * y-down) on a bitmap rendered at `dpi` with the page's effective `rotation` baked in (pdf.js
 * viewport convention), clamped to the bitmap bounds.
 *
 * `pageWidthPt`/`pageHeightPt` are the UNROTATED page dimensions (the frame `bounds` live in).
 * With scale = dpi/72, the rendered-frame top-left px rect is:
 *   r=0:   x·s,        (H−y−h)·s,   w·s, h·s
 *   r=90:  y·s,        x·s,         h·s, w·s
 *   r=180: (W−x−w)·s,  y·s,         w·s, h·s
 *   r=270: (H−y−h)·s,  (W−x−w)·s,   h·s, w·s
 *
 * Pixel buffers need INTEGER extents — the 150–300 bake DPI range is mostly not a multiple of 72,
 * so the scaled rect is fractional in the common case. Floor the start and ceil the end so the
 * pixel rect always fully COVERS the fractional one — conservative in the direction that matters
 * for redaction (better to overshoot by <1px than leave a sliver of marked content unfilled).
 */
export function boundsToPx(
  bounds: RectPtsLike,
  pageWidthPt: number,
  pageHeightPt: number,
  rotation: PageRotation,
  dpi: number,
  bitmapWidthPx: number,
  bitmapHeightPx: number,
): PxRect {
  const s = dpi / 72;
  let xPt: number;
  let yPtTop: number;
  let wPt: number;
  let hPt: number;
  switch (rotation) {
    case 90:
      xPt = bounds.y;
      yPtTop = bounds.x;
      wPt = bounds.height;
      hPt = bounds.width;
      break;
    case 180:
      xPt = pageWidthPt - bounds.x - bounds.width;
      yPtTop = bounds.y;
      wPt = bounds.width;
      hPt = bounds.height;
      break;
    case 270:
      xPt = pageHeightPt - bounds.y - bounds.height;
      yPtTop = pageWidthPt - bounds.x - bounds.width;
      wPt = bounds.height;
      hPt = bounds.width;
      break;
    default:
      xPt = bounds.x;
      yPtTop = pageHeightPt - bounds.y - bounds.height;
      wPt = bounds.width;
      hPt = bounds.height;
      break;
  }

  const x0 = Math.max(0, Math.min(bitmapWidthPx, Math.floor(xPt * s)));
  const y0 = Math.max(0, Math.min(bitmapHeightPx, Math.floor(yPtTop * s)));
  const x1 = Math.max(x0, Math.min(bitmapWidthPx, Math.ceil((xPt + wPt) * s)));
  const y1 = Math.max(y0, Math.min(bitmapHeightPx, Math.ceil((yPtTop + hPt) * s)));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Clamp a raw-frame point rect to the (unrotated) page box. Used by the blur bake so the crop,
 * the blurred bitmap, and the vector draw-back all agree on one region. */
export function clampRectToPage(rect: RectPtsLike, pageWidthPt: number, pageHeightPt: number): RectPtsLike {
  const x0 = Math.max(0, Math.min(pageWidthPt, rect.x));
  const y0 = Math.max(0, Math.min(pageHeightPt, rect.y));
  const x1 = Math.max(x0, Math.min(pageWidthPt, rect.x + rect.width));
  const y1 = Math.max(y0, Math.min(pageHeightPt, rect.y + rect.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Clamp the export's rasterization DPI to [150, 300], defaulting to 200 (03-editor-expansion §4.3). */
export function clampDpi(dpi: number | undefined): number {
  return Math.min(300, Math.max(150, dpi ?? 200));
}
