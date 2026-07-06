import { describe, expect, it } from 'vitest';
import type { RectPts } from '@pdfsuite/shared';
import {
  MIN_OBJECT_DIM,
  cornerHandlesPdf,
  objectCenter,
  pointInBoundsRotated,
  resizeBounds,
  translateBounds,
} from './objectGeometry';

const b: RectPts = { x: 10, y: 20, width: 40, height: 10 };

describe('objectCenter / translateBounds', () => {
  it('computes the center', () => {
    expect(objectCenter(b)).toEqual({ x: 30, y: 25 });
  });
  it('translates without resizing', () => {
    expect(translateBounds(b, 5, -3)).toEqual({ x: 15, y: 17, width: 40, height: 10 });
  });
});

describe('cornerHandlesPdf', () => {
  it('returns the four corners in PDF points', () => {
    const byId = new Map(cornerHandlesPdf(b).map((h) => [h.id, h]));
    expect(byId.get('sw')).toMatchObject({ x: 10, y: 20 });
    expect(byId.get('ne')).toMatchObject({ x: 50, y: 30 });
  });
});

describe('resizeBounds', () => {
  it('drags a corner with the opposite pinned', () => {
    // drag NE from (50,30) to (60,50); SW (10,20) pinned
    const r = resizeBounds(b, 'ne', 60, 50);
    expect(r).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  });

  it('clamps to the minimum size', () => {
    const r = resizeBounds(b, 'ne', 11, 21); // collapse toward SW
    expect(r.width).toBe(MIN_OBJECT_DIM);
    expect(r.height).toBe(MIN_OBJECT_DIM);
  });

  it('preserves aspect ratio when locked', () => {
    // original ratio h/w = 10/40 = 0.25; drag SE far right → height tracks width*0.25
    const square: RectPts = { x: 0, y: 0, width: 40, height: 10 };
    const r = resizeBounds(square, 'ne', 80, 100, true);
    expect(r.height / r.width).toBeCloseTo(0.25, 6);
  });
});

describe('pointInBoundsRotated', () => {
  it('hits inside and misses outside at rotation 0', () => {
    expect(pointInBoundsRotated(b, 0, { x: 30, y: 25 })).toBe(true);
    expect(pointInBoundsRotated(b, 0, { x: 5, y: 25 })).toBe(false);
  });

  it('accounts for a 90° clockwise rotation', () => {
    const box: RectPts = { x: 0, y: 0, width: 40, height: 10 }; // center (20,5)
    // Rotated 90° the footprint is tall (y from -15..25); a point 15 above center is now inside.
    expect(pointInBoundsRotated(box, 90, { x: 20, y: 20 })).toBe(true);
    // A point 10 to the right of center is now outside the narrow rotated footprint.
    expect(pointInBoundsRotated(box, 90, { x: 30, y: 5 })).toBe(false);
  });
});
