// coords.ts — viewport <-> PDF-point transforms (foundation §5.2.1, 01-frontend-pdf-engine §5).
//
// Pure functions. All persisted annotation geometry is PDF points, origin bottom-left of the
// unrotated source page, y-up. Conversion to/from the on-screen viewport happens ONLY here, via a
// structural subset of pdf.js's `PageViewport` (so this module never imports pdfjs-dist directly —
// any object satisfying `ViewportLike` works, real or test double).
import type { Pt, RectPts } from '@pdfsuite/shared';

/** Structural subset of pdf.js `PageViewport`. */
export interface ViewportLike {
  convertToPdfPoint(vx: number, vy: number): [number, number];
  convertToViewportPoint(px: number, py: number): [number, number];
  width: number;
  height: number;
  scale: number;
  rotation: number;
}

/** Top-left anchored rectangle in viewport (CSS px) space — the shape canvas ops want. */
export interface DOMRectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Screen/viewport point -> PDF point (unrotated source-page space). */
export function toPdfPoint(vp: ViewportLike, p: Pt): Pt {
  const [x, y] = vp.convertToPdfPoint(p.x, p.y);
  return { x, y };
}

/** PDF point (unrotated source-page space) -> screen/viewport point. */
export function toViewportPoint(vp: ViewportLike, p: Pt): Pt {
  const [x, y] = vp.convertToViewportPoint(p.x, p.y);
  return { x, y };
}

/**
 * Stored PDF rect (lower-left anchored, §5.2 `RectPts`) -> viewport rect (top-left anchored, for
 * canvas ops). Maps both corners through the viewport transform and normalizes — this is what
 * makes rotation "fall out" of pdf.js's transform instead of needing bespoke rotation math here.
 */
export function rectToViewport(vp: ViewportLike, r: RectPts): DOMRectLike {
  const c1 = toViewportPoint(vp, { x: r.x, y: r.y });
  const c2 = toViewportPoint(vp, { x: r.x + r.width, y: r.y + r.height });
  const x = Math.min(c1.x, c2.x);
  const y = Math.min(c1.y, c2.y);
  return { x, y, width: Math.abs(c2.x - c1.x), height: Math.abs(c2.y - c1.y) };
}

/** Viewport rect (top-left anchored) -> stored PDF rect (LOWER-LEFT anchored, §5.2 `RectPts`). */
export function rectToPdf(vp: ViewportLike, r: DOMRectLike): RectPts {
  const c1 = toPdfPoint(vp, { x: r.x, y: r.y });
  const c2 = toPdfPoint(vp, { x: r.x + r.width, y: r.y + r.height });
  const x = Math.min(c1.x, c2.x);
  const y = Math.min(c1.y, c2.y);
  return { x, y, width: Math.abs(c2.x - c1.x), height: Math.abs(c2.y - c1.y) };
}
