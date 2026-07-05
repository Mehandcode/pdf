import { describe, expect, it } from 'vitest';
import type { Annotation, Pt } from '@pdfsuite/shared';
import { eraseAt, segmentCircleParams, splitPolyline } from './eraser';

let counter = 0;
function makeId(): string {
  counter += 1;
  return `10000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`;
}

function pointsAnnotation(overrides: Partial<Annotation> & { points: Pt[] }): Annotation {
  const { points, ...rest } = overrides;
  return {
    id: makeId(),
    page: 0,
    author: 'Tester',
    timestamp: '2026-01-01T00:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points },
    color: '#000000',
    thickness: 2,
    opacity: 1,
    content: null,
    ...rest,
  };
}

describe('segmentCircleParams', () => {
  it('returns the two roots ascending for a segment crossing through a circle', () => {
    const roots = segmentCircleParams({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 0 }, 10);
    expect(roots).toHaveLength(2);
    expect(roots[0]).toBeLessThan(roots[1]);
    expect(roots[0]).toBeCloseTo(0.4, 6); // x=40
    expect(roots[1]).toBeCloseTo(0.6, 6); // x=60
  });

  it('returns [] for a non-intersecting segment', () => {
    expect(segmentCircleParams({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 500, y: 500 }, 5)).toEqual([]);
  });

  it('returns [] for a degenerate zero-length segment', () => {
    expect(segmentCircleParams({ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 0, y: 0 }, 10)).toEqual([]);
  });
});

describe('splitPolyline — pinned properties (§7.2 a-f)', () => {
  const straightLine: Pt[] = [
    { x: 0, y: 0 },
    { x: 25, y: 0 },
    { x: 50, y: 0 },
    { x: 75, y: 0 },
    { x: 100, y: 0 },
  ];

  it('(a) a circle crossing the middle of a straight N-point stroke yields exactly 2 runs', () => {
    const runs = splitPolyline(straightLine, { x: 50, y: 0 }, 10);
    expect(runs).toHaveLength(2);
  });

  it('(b) original endpoints outside the circle are preserved verbatim', () => {
    const runs = splitPolyline(straightLine, { x: 50, y: 0 }, 10);
    expect(runs[0][0]).toEqual({ x: 0, y: 0 });
    expect(runs[runs.length - 1][runs[runs.length - 1].length - 1]).toEqual({ x: 100, y: 0 });
  });

  it('(c) new endpoints lie exactly on the circle', () => {
    const center = { x: 50, y: 0 };
    const radius = 10;
    const runs = splitPolyline(straightLine, center, radius);
    const newEndpointOfRun0 = runs[0][runs[0].length - 1];
    const newEndpointOfRun1 = runs[1][0];
    expect(Math.hypot(newEndpointOfRun0.x - center.x, newEndpointOfRun0.y - center.y)).toBeCloseTo(radius, 9);
    expect(Math.hypot(newEndpointOfRun1.x - center.x, newEndpointOfRun1.y - center.y)).toBeCloseTo(radius, 9);
  });

  it('(d) a circle covering the whole stroke yields 0 runs', () => {
    const runs = splitPolyline(straightLine, { x: 50, y: 0 }, 200);
    expect(runs).toHaveLength(0);
  });

  it('(e) a non-intersecting circle yields 1 run equal to the input', () => {
    const runs = splitPolyline(straightLine, { x: 500, y: 500 }, 5);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toEqual(straightLine);
  });

  it('(f) multiple disjoint crossings yield the correct split counts', () => {
    // Alternating outside/inside/outside/inside/outside vertices around a unit circle at origin;
    // each consecutive pair sits on strictly opposite sides ⇒ exactly one crossing per segment ⇒
    // 4 crossings total ⇒ 3 kept runs (prefix, middle gap, suffix).
    const zigzag: Pt[] = [
      { x: -3, y: 0 }, // outside (dist 3)
      { x: -0.5, y: 0.2 }, // inside (dist ~0.54)
      { x: 0, y: -3 }, // outside (dist 3)
      { x: 0.2, y: 0.5 }, // inside (dist ~0.54)
      { x: 3, y: 0 }, // outside (dist 3)
    ];
    const runs = splitPolyline(zigzag, { x: 0, y: 0 }, 1);
    expect(runs).toHaveLength(3);
    expect(runs[0][0]).toEqual(zigzag[0]);
    expect(runs[runs.length - 1][runs[runs.length - 1].length - 1]).toEqual(zigzag[4]);
  });

  it('degenerate input (<2 points) returns no runs', () => {
    expect(splitPolyline([{ x: 0, y: 0 }], { x: 0, y: 0 }, 1)).toEqual([]);
  });
});

describe('eraseAt — points variant (pen/highlighter/line/drawn-signature)', () => {
  it('splits a crossed stroke into fragments preserving style/tool/author', () => {
    const stroke = pointsAnnotation({
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
      ],
      color: '#ABCDEF',
      thickness: 3,
      opacity: 0.7,
      tool: 'highlighter',
    });
    const result = eraseAt([stroke], { x: 50, y: 0 }, 10);
    expect(result.removedIds).toEqual([stroke.id]);
    expect(result.added).toHaveLength(2);
    for (const fragment of result.added) {
      expect(fragment.color).toBe('#ABCDEF');
      expect(fragment.thickness).toBe(3);
      expect(fragment.opacity).toBe(0.7);
      expect(fragment.tool).toBe('highlighter');
      expect(fragment.author).toBe(stroke.author);
      expect(fragment.id).not.toBe(stroke.id);
    }
  });

  it('leaves a non-intersecting stroke untouched (fast path)', () => {
    const stroke = pointsAnnotation({ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] });
    const result = eraseAt([stroke], { x: 1000, y: 1000 }, 1);
    expect(result.removedIds).toEqual([]);
    expect(result.added).toEqual([]);
  });

  it('a fully-covered stroke is removed with zero fragments', () => {
    const stroke = pointsAnnotation({ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] });
    const result = eraseAt([stroke], { x: 5, y: 0 }, 100);
    expect(result.removedIds).toEqual([stroke.id]);
    expect(result.added).toEqual([]);
  });

  it('a 2-point line whose interior is erased produces no sub-2-point fragments', () => {
    const line = pointsAnnotation({ tool: 'line', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
    // circle at one end only, small enough that one run degenerates to a single point
    const result = eraseAt([line], { x: 0, y: 0 }, 5);
    for (const fragment of result.added) {
      if (fragment.pointsOrBounds.type === 'points') {
        expect(fragment.pointsOrBounds.points.length).toBeGreaterThanOrEqual(2);
      }
    }
  });
});

describe('eraseAt — bounds/quads variant (atomic delete)', () => {
  it('deletes a filled rect when the circle intersects it', () => {
    const rect: Annotation = {
      id: makeId(),
      page: 0,
      author: 'Tester',
      timestamp: '2026-01-01T00:00:00.000Z',
      tool: 'rect',
      fill: true,
      thickness: 0,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 20, height: 20 },
      color: '#000000',
      opacity: 1,
      content: null,
    };
    const result = eraseAt([rect], { x: 10, y: 10 }, 2);
    expect(result.removedIds).toEqual([rect.id]);
    expect(result.added).toEqual([]);
  });

  it('does NOT delete a hollow rect when the circle only passes through the interior', () => {
    const rect: Annotation = {
      id: makeId(),
      page: 0,
      author: 'Tester',
      timestamp: '2026-01-01T00:00:00.000Z',
      tool: 'rect',
      thickness: 2,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 100, height: 100 },
      color: '#000000',
      opacity: 1,
      content: null,
    };
    const result = eraseAt([rect], { x: 50, y: 50 }, 5); // dead center, far from any edge
    expect(result.removedIds).toEqual([]);
  });

  it('DOES delete a hollow rect when the circle is near its outline', () => {
    const rect: Annotation = {
      id: makeId(),
      page: 0,
      author: 'Tester',
      timestamp: '2026-01-01T00:00:00.000Z',
      tool: 'rect',
      thickness: 2,
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 100, height: 100 },
      color: '#000000',
      opacity: 1,
      content: null,
    };
    const result = eraseAt([rect], { x: 0, y: 50 }, 2); // right on the left edge
    expect(result.removedIds).toEqual([rect.id]);
  });

  it('deletes a quads annotation when the circle hits any of its rects', () => {
    const highlight: Annotation = {
      id: makeId(),
      page: 0,
      author: 'Tester',
      timestamp: '2026-01-01T00:00:00.000Z',
      tool: 'text-highlight',
      thickness: 0,
      pointsOrBounds: {
        type: 'quads',
        rects: [
          { x: 0, y: 0, width: 50, height: 10 },
          { x: 0, y: 50, width: 50, height: 10 },
        ],
      },
      color: '#FFFF00',
      opacity: 0.4,
      content: null,
    };
    const result = eraseAt([highlight], { x: 25, y: 55 }, 3);
    expect(result.removedIds).toEqual([highlight.id]);
  });
});
