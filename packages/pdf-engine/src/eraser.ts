// eraser.ts — adjustable partial vector eraser geometry (01-frontend-pdf-engine.md §7).
// The eraser is an edit MODE, not a ToolId (§7, Amendment A3): it never creates its own
// annotation type, only mutates/splits existing ones (fragments keep the source's `tool`).
import type { Annotation, Pt, RectPts } from '@pdfsuite/shared';
import { distanceToRectOutline } from './hitTest';

export interface EraseResult {
  removedIds: string[]; // annotations fully consumed or replaced
  added: Annotation[]; // replacement fragments (fresh ids, style preserved)
}

const DEDUPE_EPS = 1e-9;

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * Segment-circle intersection params t in (0,1), ascending, deduplicated (tangency). Degenerate
 * (zero-length) segment ⇒ []. Exported for tests (§7.2).
 */
export function segmentCircleParams(a: Pt, b: Pt, c: Pt, r: number): number[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dd = dx * dx + dy * dy;
  if (dd < 1e-12) return [];
  const fx = a.x - c.x;
  const fy = a.y - c.y;
  const bCoef = 2 * (dx * fx + dy * fy);
  const cCoef = fx * fx + fy * fy - r * r;
  const disc = bCoef * bCoef - 4 * dd * cCoef;
  if (disc < 0) return [];
  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-bCoef - sqrtDisc) / (2 * dd);
  const t2 = (-bCoef + sqrtDisc) / (2 * dd);
  const roots = [t1, t2].filter((t) => t > 0 && t < 1).sort((x, y) => x - y);
  const out: number[] = [];
  for (const t of roots) {
    if (out.length === 0 || Math.abs(t - out[out.length - 1]) > 1e-7) out.push(t);
  }
  return out;
}

/**
 * Split one polyline by the eraser circle; each returned run has >= 2 points. Erased predicate is
 * centerline-based (thickness intentionally ignored, §7.2). Exported for tests.
 */
export function splitPolyline(points: readonly Pt[], c: Pt, r: number): Pt[][] {
  if (points.length < 2) return [];
  const inside = (p: Pt): boolean => Math.hypot(p.x - c.x, p.y - c.y) <= r;

  const runs: Pt[][] = [];
  let cur: Pt[] = [];
  const keepPoint = (p: Pt): void => {
    if (cur.length === 0 || dist(p, cur[cur.length - 1]) > DEDUPE_EPS) cur.push(p);
  };
  const closeRun = (): void => {
    if (cur.length >= 2) runs.push(cur);
    cur = [];
  };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (i === 0 && !inside(a)) keepPoint(a);
    let state = inside(a); // true = currently inside the eraser circle
    const ts = segmentCircleParams(a, b, c, r);
    for (const t of ts) {
      const p = lerp(a, b, t);
      if (state) {
        // exiting the circle -> start keeping
        keepPoint(p);
      } else {
        // entering the circle -> cut here
        keepPoint(p);
        closeRun();
      }
      state = !state;
    }
    if (!state) keepPoint(b);
    else closeRun(); // tail erased; any run already closed above
  }
  closeRun();
  return runs;
}

function circleIntersectsRect(c: Pt, r: number, rect: RectPts): boolean {
  const closestX = Math.max(rect.x, Math.min(c.x, rect.x + rect.width));
  const closestY = Math.max(rect.y, Math.min(c.y, rect.y + rect.height));
  return Math.hypot(c.x - closestX, c.y - closestY) <= r;
}

function circleNearRectEdge(c: Pt, r: number, rect: RectPts): boolean {
  return distanceToRectOutline(c, rect) <= r;
}

function hitsBoundsOrQuads(a: Annotation, c: Pt, r: number): boolean {
  const pb = a.pointsOrBounds;
  if (pb.type === 'bounds') {
    // Hollow rect (canonical `fill` flag, absent/false = hollow): only erase when the circle is
    // near the OUTLINE, not anywhere in the interior (erasing "through" an empty rect must not
    // delete it). Filled rects/comments/links/uploaded signatures use full-rect intersection.
    const hollow = a.tool === 'rect' && a.fill !== true;
    if (hollow) return circleNearRectEdge(c, r + a.thickness / 2, pb);
    return circleIntersectsRect(c, r, pb);
  }
  // quads: any rect hit
  if (pb.type === 'quads') {
    return pb.rects.some((q) => circleIntersectsRect(c, r, q));
  }
  return false;
}

/** One eraser step: circle at `center` (PDF points) with `radius` (PDF points). Pure. */
export function eraseAt(pageAnnotations: readonly Annotation[], center: Pt, radius: number): EraseResult {
  const removedIds: string[] = [];
  const added: Annotation[] = [];

  for (const a of pageAnnotations) {
    const pb = a.pointsOrBounds;
    if (pb.type === 'points') {
      const runs = splitPolyline(pb.points, center, radius);
      const unchanged =
        runs.length === 1 &&
        runs[0].length === pb.points.length &&
        runs[0].every((p, i) => p.x === pb.points[i].x && p.y === pb.points[i].y);
      if (unchanged) continue;

      removedIds.push(a.id);
      for (const run of runs) {
        if (a.tool === 'line' && run.length < 2) continue;
        added.push({
          ...a,
          id: crypto.randomUUID(),
          pointsOrBounds: { type: 'points', points: run },
          timestamp: new Date().toISOString(),
        });
      }
    } else if (hitsBoundsOrQuads(a, center, radius)) {
      removedIds.push(a.id);
    }
  }

  return { removedIds, added };
}
