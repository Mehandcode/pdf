// Pure per-annotation geometry: bounding box, translate (move), and bbox-affine scale (resize)
// (01-frontend-pdf-engine.md §8.2). All in PDF-point space; framework-free/Node-testable.
import type { Annotation, Pt, RectPts } from '@pdfsuite/shared';

const MIN_DIM = 1e-3;

/** Bounding box of an annotation in PDF-point space (union for `quads`). */
export function annotationBoundsPdf(a: Annotation): RectPts {
  const pb = a.pointsOrBounds;
  if (pb.type === 'bounds') return pb;
  if (pb.type === 'points') {
    const xs = pb.points.map((p) => p.x);
    const ys = pb.points.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(MIN_DIM, Math.max(...xs) - x), height: Math.max(MIN_DIM, Math.max(...ys) - y) };
  }
  const x = Math.min(...pb.rects.map((r) => r.x));
  const y = Math.min(...pb.rects.map((r) => r.y));
  const right = Math.max(...pb.rects.map((r) => r.x + r.width));
  const top = Math.max(...pb.rects.map((r) => r.y + r.height));
  return { x, y, width: Math.max(MIN_DIM, right - x), height: Math.max(MIN_DIM, top - y) };
}

/** Move mode (§8.2): translate every coordinate by `(dx, dy)`. */
export function translateAnnotation(a: Annotation, dx: number, dy: number): Annotation {
  const pb = a.pointsOrBounds;
  if (pb.type === 'points') {
    return { ...a, pointsOrBounds: { type: 'points', points: pb.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) } };
  }
  if (pb.type === 'bounds') {
    return { ...a, pointsOrBounds: { ...pb, x: pb.x + dx, y: pb.y + dy } };
  }
  return { ...a, pointsOrBounds: { type: 'quads', rects: pb.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy })) } };
}

/**
 * Resize mode (§8.2): map every point through the bbox affine
 * `p' = newBBox.origin + (p - oldBBox.origin) * (newBBox.size / oldBBox.size)`.
 * `quads` are not resizable (text-anchored) — returned unchanged.
 */
export function scaleAnnotationFromBBox(a: Annotation, oldBBox: RectPts, newBBox: RectPts): Annotation {
  const sx = oldBBox.width === 0 ? 1 : newBBox.width / oldBBox.width;
  const sy = oldBBox.height === 0 ? 1 : newBBox.height / oldBBox.height;
  const map = (p: Pt): Pt => ({ x: newBBox.x + (p.x - oldBBox.x) * sx, y: newBBox.y + (p.y - oldBBox.y) * sy });

  const pb = a.pointsOrBounds;
  if (pb.type === 'points') {
    return { ...a, pointsOrBounds: { type: 'points', points: pb.points.map(map) } };
  }
  if (pb.type === 'bounds') {
    const c1 = map({ x: pb.x, y: pb.y });
    const c2 = map({ x: pb.x + pb.width, y: pb.y + pb.height });
    return {
      ...a,
      pointsOrBounds: {
        type: 'bounds',
        x: Math.min(c1.x, c2.x),
        y: Math.min(c1.y, c2.y),
        width: Math.max(MIN_DIM, Math.abs(c2.x - c1.x)),
        height: Math.max(MIN_DIM, Math.abs(c2.y - c1.y)),
      },
    };
  }
  return a;
}

/** Arrow-key nudge (§8.2): 1pt, or 10pt with Shift. */
export function nudgeDelta(shiftKey: boolean, direction: 'up' | 'down' | 'left' | 'right'): Pt {
  const step = shiftKey ? 10 : 1;
  switch (direction) {
    case 'up':
      return { x: 0, y: step };
    case 'down':
      return { x: 0, y: -step };
    case 'left':
      return { x: -step, y: 0 };
    case 'right':
      return { x: step, y: 0 };
  }
}

/** Resize-handle corner positions (viewport space) for a bbox, given a square handle size. */
export interface HandlePoint {
  id: 'nw' | 'ne' | 'sw' | 'se';
  x: number;
  y: number;
}

export function cornerHandlePositions(bboxViewport: RectPts): HandlePoint[] {
  return [
    { id: 'nw', x: bboxViewport.x, y: bboxViewport.y },
    { id: 'ne', x: bboxViewport.x + bboxViewport.width, y: bboxViewport.y },
    { id: 'sw', x: bboxViewport.x, y: bboxViewport.y + bboxViewport.height },
    { id: 'se', x: bboxViewport.x + bboxViewport.width, y: bboxViewport.y + bboxViewport.height },
  ];
}

/** New bbox after dragging one corner handle to a new viewport point (opposite corner pinned). */
export function bboxFromHandleDrag(bbox: RectPts, handle: HandlePoint['id'], newX: number, newY: number): RectPts {
  const left = bbox.x;
  const top = bbox.y;
  const right = bbox.x + bbox.width;
  const bottom = bbox.y + bbox.height;
  let nx0 = left;
  let ny0 = top;
  let nx1 = right;
  let ny1 = bottom;
  if (handle === 'nw') {
    nx0 = newX;
    ny0 = newY;
  } else if (handle === 'ne') {
    nx1 = newX;
    ny0 = newY;
  } else if (handle === 'sw') {
    nx0 = newX;
    ny1 = newY;
  } else {
    nx1 = newX;
    ny1 = newY;
  }
  return {
    x: Math.min(nx0, nx1),
    y: Math.min(ny0, ny1),
    width: Math.max(MIN_DIM, Math.abs(nx1 - nx0)),
    height: Math.max(MIN_DIM, Math.abs(ny1 - ny0)),
  };
}
