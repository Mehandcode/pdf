// smoothing.ts — pen stroke smoothing (01-frontend-pdf-engine.md §6 pen, Amendment A4).
//
// perfect-freehand is used for its input smoothing/streamline (`getStrokePoints`, the pre-outline
// centerline) — NOT `getStroke`'s variable-width outline polygon, since the persisted shape is a
// constant-width round-cap polyline (Amendment A4: export/pdf-lib parity requires a deterministic
// shape). The centerline is then simplified with Ramer-Douglas-Peucker.
import { getStrokePoints } from 'perfect-freehand';
import type { Pt } from '@pdfsuite/shared';
import { pointToSegmentDistance } from './hitTest';

export interface SmoothPenStrokeOptions {
  streamline?: number;
  epsilonPx?: number;
}

/**
 * perfect-freehand getStroke for smoothing -> centerline -> RDP simplify. Pure; unit-tested for
 * monotonic point-count reduction and endpoint preservation (§6 pen, Amendment A4).
 */
export function smoothPenStroke(raw: readonly Pt[], opts: SmoothPenStrokeOptions = {}): Pt[] {
  if (raw.length === 0) return [];
  if (raw.length === 1) return [{ ...raw[0] }, { ...raw[0] }];

  const streamline = opts.streamline ?? 0.5;
  const epsilonPx = opts.epsilonPx ?? 0.75;

  const strokePoints = getStrokePoints(
    raw.map((p) => [p.x, p.y]),
    { size: 1, streamline, smoothing: 0.5, simulatePressure: false, last: true },
  );

  let centerline: Pt[] = strokePoints.map((sp) => ({ x: sp.point[0], y: sp.point[1] }));
  if (centerline.length < 2) centerline = raw.map((p) => ({ ...p }));

  const simplified = rdpSimplify(centerline, epsilonPx);

  // Endpoint preservation is enforced against the ORIGINAL raw input (not perfect-freehand's
  // smoothed centerline), which may nudge the very first/last sample slightly.
  simplified[0] = { ...raw[0] };
  simplified[simplified.length - 1] = { ...raw[raw.length - 1] };
  return simplified;
}

/** Ramer-Douglas-Peucker simplification. Always keeps the first and last point. */
function rdpSimplify(points: readonly Pt[], epsilon: number): Pt[] {
  if (points.length <= 2) return points.map((p) => ({ ...p }));

  const end = points.length - 1;
  let maxDist = 0;
  let splitIndex = 0;
  for (let i = 1; i < end; i++) {
    const d = pointToSegmentDistance(points[i], points[0], points[end]);
    if (d > maxDist) {
      maxDist = d;
      splitIndex = i;
    }
  }

  if (maxDist > epsilon) {
    const left = rdpSimplify(points.slice(0, splitIndex + 1), epsilon);
    const right = rdpSimplify(points.slice(splitIndex), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [{ ...points[0] }, { ...points[end] }];
}
