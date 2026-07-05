import { describe, expect, it } from 'vitest';
import type { Annotation } from '@pdfsuite/shared';
import {
  annotationBoundsPdf,
  bboxFromHandleDrag,
  cornerHandlePositions,
  nudgeDelta,
  scaleAnnotationFromBBox,
  translateAnnotation,
} from './annotationGeometry';

function makeAnnotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    page: 0,
    author: 'Ada',
    timestamp: new Date().toISOString(),
    tool: 'rect',
    pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 20, height: 30 },
    color: '#000000',
    thickness: 2,
    opacity: 1,
    content: null,
    ...overrides,
  };
}

describe('annotationBoundsPdf', () => {
  it('returns the rect directly for bounds', () => {
    const a = makeAnnotation();
    expect(annotationBoundsPdf(a)).toEqual({ type: 'bounds', x: 10, y: 10, width: 20, height: 30 });
  });

  it('computes the bbox of a points polyline', () => {
    const a = makeAnnotation({
      tool: 'pen',
      pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 4, y: -3 }] },
    });
    const bbox = annotationBoundsPdf(a);
    expect(bbox.x).toBe(0);
    expect(bbox.y).toBe(-3);
    expect(bbox.width).toBe(10);
    expect(bbox.height).toBe(8);
  });

  it('computes the union bbox of quads', () => {
    const a = makeAnnotation({
      tool: 'text-highlight',
      pointsOrBounds: {
        type: 'quads',
        rects: [
          { x: 0, y: 0, width: 10, height: 5 },
          { x: 20, y: 10, width: 10, height: 5 },
        ],
      },
    });
    expect(annotationBoundsPdf(a)).toEqual({ x: 0, y: 0, width: 30, height: 15 });
  });
});

describe('translateAnnotation', () => {
  it('translates a bounds rect', () => {
    const a = makeAnnotation();
    const moved = translateAnnotation(a, 5, -5);
    expect(moved.pointsOrBounds).toEqual({ type: 'bounds', x: 15, y: 5, width: 20, height: 30 });
  });

  it('translates every point of a polyline', () => {
    const a = makeAnnotation({ tool: 'pen', pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } });
    const moved = translateAnnotation(a, 2, 3);
    expect(moved.pointsOrBounds).toEqual({ type: 'points', points: [{ x: 2, y: 3 }, { x: 3, y: 4 }] });
  });
});

describe('scaleAnnotationFromBBox', () => {
  it('scales a bounds rect to a new bbox', () => {
    const a = makeAnnotation();
    const oldBBox = { x: 10, y: 10, width: 20, height: 30 };
    const newBBox = { x: 0, y: 0, width: 40, height: 60 };
    const scaled = scaleAnnotationFromBBox(a, oldBBox, newBBox);
    expect(scaled.pointsOrBounds).toEqual({ type: 'bounds', x: 0, y: 0, width: 40, height: 60 });
  });

  it('leaves quads unchanged (text-anchored, not resizable)', () => {
    const a = makeAnnotation({
      tool: 'text-highlight',
      pointsOrBounds: { type: 'quads', rects: [{ x: 0, y: 0, width: 10, height: 5 }] },
    });
    const scaled = scaleAnnotationFromBBox(a, { x: 0, y: 0, width: 10, height: 5 }, { x: 5, y: 5, width: 20, height: 10 });
    expect(scaled.pointsOrBounds).toEqual(a.pointsOrBounds);
  });
});

describe('nudgeDelta', () => {
  it('is 1pt by default and 10pt with shift', () => {
    expect(nudgeDelta(false, 'right')).toEqual({ x: 1, y: 0 });
    expect(nudgeDelta(true, 'up')).toEqual({ x: 0, y: 10 });
  });
});

describe('handles', () => {
  it('computes the 4 corner positions', () => {
    const positions = cornerHandlePositions({ x: 0, y: 0, width: 10, height: 20 });
    expect(positions).toEqual([
      { id: 'nw', x: 0, y: 0 },
      { id: 'ne', x: 10, y: 0 },
      { id: 'sw', x: 0, y: 20 },
      { id: 'se', x: 10, y: 20 },
    ]);
  });

  it('bboxFromHandleDrag pins the opposite corner', () => {
    const bbox = { x: 0, y: 0, width: 10, height: 10 };
    const next = bboxFromHandleDrag(bbox, 'se', 30, 40);
    expect(next).toEqual({ x: 0, y: 0, width: 30, height: 40 });
  });
});
