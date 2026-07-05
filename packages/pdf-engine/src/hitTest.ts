// hitTest.ts — pure hit-testing (01-frontend-pdf-engine.md §8.1).
//
// Filename note: foundation §3's file tree folds "hit-test" into annotationOps.ts's one-line
// description, but the task/spec bullet list calls it out as its own pure unit-test surface
// separate from the AnnotationOps command class. Kept as its own module here for a focused,
// dependency-free test surface; annotationOps.ts and eraser.ts both import `pointToSegmentDistance`
// from here (the spec explicitly says it's "exported for reuse by the eraser tests").
import type { Annotation, Pt, RectPts } from '@pdfsuite/shared';

/** Standard projection-clamped point-to-segment distance. Exported for reuse (eraser, smoothing). */
export function pointToSegmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

function pointInRect(p: Pt, r: RectPts, tolerance: number): boolean {
  return (
    p.x >= r.x - tolerance &&
    p.x <= r.x + r.width + tolerance &&
    p.y >= r.y - tolerance &&
    p.y <= r.y + r.height + tolerance
  );
}

/** Distance from a point to the nearest of a rect's 4 edges (its outline, not its interior). */
export function distanceToRectOutline(p: Pt, r: RectPts): number {
  const c00 = { x: r.x, y: r.y };
  const c10 = { x: r.x + r.width, y: r.y };
  const c11 = { x: r.x + r.width, y: r.y + r.height };
  const c01 = { x: r.x, y: r.y + r.height };
  const edges: [Pt, Pt][] = [
    [c00, c10],
    [c10, c11],
    [c11, c01],
    [c01, c00],
  ];
  return Math.min(...edges.map(([a, b]) => pointToSegmentDistance(p, a, b)));
}

function isHit(a: Annotation, p: Pt, tolerance: number): boolean {
  const pb = a.pointsOrBounds;
  if (pb.type === 'points') {
    const halfThickness = a.thickness / 2;
    if (pb.points.length < 2) {
      const only = pb.points[0];
      return Math.hypot(p.x - only.x, p.y - only.y) <= halfThickness + tolerance;
    }
    for (let i = 0; i < pb.points.length - 1; i++) {
      if (pointToSegmentDistance(p, pb.points[i], pb.points[i + 1]) <= halfThickness + tolerance) {
        return true;
      }
    }
    return false;
  }
  if (pb.type === 'bounds') {
    // Canonical `fill` flag (shared/annotations.ts) supersedes the interim thickness-based hollow
    // encoding: rect is hollow unless `fill === true`; other bounds tools (comment/link/signature
    // upload) are always treated as filled hit-targets.
    const hollow = a.tool === 'rect' && a.fill !== true;
    if (hollow) {
      return distanceToRectOutline(p, pb) <= a.thickness / 2 + tolerance;
    }
    return pointInRect(p, pb, tolerance);
  }
  // 'quads' — text-highlight/underline/strikeout: point in any rect, expanded by tolerance. The
  // quad rects ARE the full line-fragment box (not a thinned sub-region), so the "fat target for
  // thin lines" requirement from §8.1 falls out of testing against the whole quad box already.
  return pb.rects.some((q) => pointInRect(p, q, tolerance));
}

/**
 * Topmost hit (annots are in z-order = paint order; we iterate in reverse). Pure, unit-tested per
 * the §8.1 variant table.
 */
export function hitTest(annots: readonly Annotation[], p: Pt, tolerancePdf: number): Annotation | null {
  for (let i = annots.length - 1; i >= 0; i--) {
    if (isHit(annots[i], p, tolerancePdf)) return annots[i];
  }
  return null;
}
