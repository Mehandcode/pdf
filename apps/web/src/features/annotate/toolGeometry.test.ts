import { describe, expect, it } from 'vitest';
import {
  clampBoxInsidePage,
  exceedsDragThreshold,
  mergeLineFragments,
  normalizeRect,
  sampleAlongSegment,
  snapLineEndpoint,
} from './toolGeometry';

describe('normalizeRect', () => {
  it('normalizes any two corners to a top-left rect', () => {
    expect(normalizeRect({ x: 50, y: 60 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, width: 40, height: 40 });
  });
});

describe('exceedsDragThreshold', () => {
  it('rejects sub-3px drags', () => {
    expect(exceedsDragThreshold({ x: 0, y: 0 }, { x: 1, y: 1 })).toBe(false);
  });
  it('accepts drags past the threshold', () => {
    expect(exceedsDragThreshold({ x: 0, y: 0 }, { x: 10, y: 0 })).toBe(true);
  });
});

describe('snapLineEndpoint', () => {
  it('snaps to 0/45/90/135/180 degrees, preserving length', () => {
    const start = { x: 0, y: 0 };
    const nearHorizontal = snapLineEndpoint(start, { x: 100, y: 5 });
    expect(nearHorizontal.y).toBeCloseTo(0, 5);
    expect(nearHorizontal.x).toBeCloseTo(Math.hypot(100, 5), 5);

    const near45 = snapLineEndpoint(start, { x: 100, y: 95 });
    expect(near45.x).toBeCloseTo(near45.y, 5);

    const near90 = snapLineEndpoint(start, { x: 5, y: 100 });
    expect(near90.x).toBeCloseTo(0, 5);
  });
});

describe('mergeLineFragments', () => {
  it('merges rects on the same visual line (>=60% y-overlap)', () => {
    const rects = [
      { x: 0, y: 100, width: 50, height: 10 },
      { x: 50, y: 101, width: 50, height: 10 },
    ];
    const merged = mergeLineFragments(rects);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual({ x: 0, y: 100, width: 100, height: 11 });
  });

  it('keeps separate rects on different lines', () => {
    const rects = [
      { x: 0, y: 0, width: 50, height: 10 },
      { x: 0, y: 50, width: 50, height: 10 },
    ];
    expect(mergeLineFragments(rects)).toHaveLength(2);
  });

  it('drops zero-area rects', () => {
    expect(mergeLineFragments([{ x: 0, y: 0, width: 0, height: 10 }])).toHaveLength(0);
  });
});

describe('sampleAlongSegment', () => {
  it('produces points no farther apart than spacing', () => {
    const pts = sampleAlongSegment({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(pts.length).toBeGreaterThanOrEqual(10);
    expect(pts[pts.length - 1]).toEqual({ x: 100, y: 0 });
  });

  it('returns the endpoint for a zero-length segment', () => {
    expect(sampleAlongSegment({ x: 5, y: 5 }, { x: 5, y: 5 }, 10)).toEqual([{ x: 5, y: 5 }]);
  });
});

describe('clampBoxInsidePage', () => {
  it('clamps a box back inside the page bounds', () => {
    expect(clampBoxInsidePage({ x: -5, y: -5, width: 20, height: 20 }, 100, 100)).toEqual({
      x: 0,
      y: 0,
      width: 20,
      height: 20,
    });
    expect(clampBoxInsidePage({ x: 95, y: 95, width: 20, height: 20 }, 100, 100)).toEqual({
      x: 80,
      y: 80,
      width: 20,
      height: 20,
    });
  });
});
