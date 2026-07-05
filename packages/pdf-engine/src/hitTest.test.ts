import { describe, expect, it } from 'vitest';
import type { Annotation } from '@pdfsuite/shared';
import { distanceToRectOutline, hitTest, pointToSegmentDistance } from './hitTest';

let counter = 0;
function makeId(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`;
}

function baseAnnotation(overrides: Partial<Annotation>): Annotation {
  return {
    id: makeId(),
    page: 0,
    author: 'Tester',
    timestamp: '2026-01-01T00:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
    color: '#000000',
    thickness: 2,
    opacity: 1,
    content: null,
    ...overrides,
  };
}

describe('pointToSegmentDistance', () => {
  it('is 0 exactly on the segment', () => {
    expect(pointToSegmentDistance({ x: 5, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(0);
  });
  it('clamps to nearest endpoint beyond the segment', () => {
    expect(pointToSegmentDistance({ x: -5, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5);
    expect(pointToSegmentDistance({ x: 15, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5);
  });
  it('handles a degenerate (zero-length) segment as point distance', () => {
    expect(pointToSegmentDistance({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(5);
  });
});

describe('hitTest — points variant (pen/highlighter/line)', () => {
  it('hits within thickness/2 + tolerance of a segment', () => {
    const a = baseAnnotation({
      tool: 'pen',
      thickness: 4,
      pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
    });
    expect(hitTest([a], { x: 50, y: 1 }, 1)).toBe(a);
    expect(hitTest([a], { x: 50, y: 10 }, 1)).toBeNull();
  });

  it('a 2-point line variant hits along its single segment', () => {
    const a = baseAnnotation({
      tool: 'line',
      thickness: 2,
      pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] },
    });
    expect(hitTest([a], { x: 5, y: 5 }, 0.5)).toBe(a);
  });
});

describe('hitTest — bounds variant', () => {
  it('filled rect: interior click hits', () => {
    const a = baseAnnotation({
      tool: 'rect',
      fill: true,
      thickness: 0,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 100, height: 50 },
    });
    expect(hitTest([a], { x: 50, y: 25 }, 0)).toBe(a);
  });

  it('hollow rect (fill absent): interior click falls through, outline click hits', () => {
    const a = baseAnnotation({
      tool: 'rect',
      thickness: 2,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 100, height: 50 },
    });
    expect(hitTest([a], { x: 50, y: 25 }, 0)).toBeNull(); // interior — falls through
    expect(hitTest([a], { x: 0, y: 25 }, 0.5)).toBe(a); // left edge
  });

  it('comment/link/signature bounds are always filled targets regardless of fill flag', () => {
    const a = baseAnnotation({
      tool: 'comment',
      thickness: 0,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 20, height: 20 },
      content: 'hi',
    });
    expect(hitTest([a], { x: 10, y: 10 }, 0)).toBe(a);
  });
});

describe('hitTest — quads variant', () => {
  it('hits any rect of the quad set, expanded by tolerance', () => {
    const a = baseAnnotation({
      tool: 'text-underline',
      thickness: 1.5,
      pointsOrBounds: {
        type: 'quads',
        rects: [
          { x: 0, y: 0, width: 50, height: 10 },
          { x: 0, y: 20, width: 50, height: 10 },
        ],
      },
    });
    expect(hitTest([a], { x: 25, y: 25 }, 0)).toBe(a);
    expect(hitTest([a], { x: 25, y: 15 }, 0)).toBeNull();
    expect(hitTest([a], { x: 25, y: 15 }, 5.5)).toBe(a); // tolerance bridges the gap
  });
});

describe('hitTest — topmost wins, reverse paint order', () => {
  it('returns the last (topmost) matching annotation', () => {
    const bottom = baseAnnotation({
      tool: 'rect',
      fill: true,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 100, height: 100 },
    });
    const top = baseAnnotation({
      tool: 'rect',
      fill: true,
      pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 20, height: 20 },
    });
    expect(hitTest([bottom, top], { x: 15, y: 15 }, 0)).toBe(top);
  });

  it('returns null when nothing hits', () => {
    const a = baseAnnotation({
      tool: 'rect',
      fill: true,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 10, height: 10 },
    });
    expect(hitTest([a], { x: 500, y: 500 }, 0)).toBeNull();
  });
});

describe('distanceToRectOutline', () => {
  it('is 0 exactly on an edge, positive inside', () => {
    const r = { x: 0, y: 0, width: 10, height: 10 };
    expect(distanceToRectOutline({ x: 5, y: 0 }, r)).toBeCloseTo(0);
    expect(distanceToRectOutline({ x: 5, y: 5 }, r)).toBeCloseTo(5);
  });
});
