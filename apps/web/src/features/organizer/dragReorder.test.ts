import { describe, expect, it } from 'vitest';
import { computeDropIndex, isNoopDrop } from './dragReorder';

const row = (n: number, w = 100, h = 140): { x: number; y: number; width: number; height: number }[] =>
  Array.from({ length: n }, (_, i) => ({ x: i * w, y: 0, width: w, height: h }));

describe('computeDropIndex', () => {
  it('returns 0 for an empty grid', () => {
    expect(computeDropIndex([], { x: 50, y: 50 })).toBe(0);
  });

  it('drops before the first cell when pointer is left of its center', () => {
    const cells = row(3);
    expect(computeDropIndex(cells, { x: 10, y: 70 })).toBe(0);
  });

  it('drops after the last cell when pointer is right of its center', () => {
    const cells = row(3);
    expect(computeDropIndex(cells, { x: 290, y: 70 })).toBe(3);
  });

  it('drops between two cells at the midpoint', () => {
    const cells = row(3); // centers at 50, 150, 250
    expect(computeDropIndex(cells, { x: 100, y: 70 })).toBe(1); // right half of cell 0 -> before cell 1
    expect(computeDropIndex(cells, { x: 149, y: 70 })).toBe(1); // left half of cell 1 -> before cell 1
  });

  it('picks the nearest row in a multi-row grid', () => {
    const topRow = row(2);
    const bottomRow = row(2).map((c) => ({ ...c, y: 140 }));
    const cells = [...topRow, ...bottomRow];
    // Pointer near the bottom row, left cell -> before index 2 (first bottom cell)
    expect(computeDropIndex(cells, { x: 10, y: 200 })).toBe(2);
  });
});

describe('isNoopDrop', () => {
  it('is a no-op for a contiguous block dropped anywhere within its own span', () => {
    expect(isNoopDrop([2, 3, 4], 2)).toBe(true);
    expect(isNoopDrop([2, 3, 4], 3)).toBe(true);
    expect(isNoopDrop([2, 3, 4], 5)).toBe(true);
  });

  it('is not a no-op when dropping outside the span', () => {
    expect(isNoopDrop([2, 3, 4], 0)).toBe(false);
    expect(isNoopDrop([2, 3, 4], 6)).toBe(false);
  });

  it('is not a no-op for a non-contiguous selection', () => {
    expect(isNoopDrop([1, 3], 2)).toBe(false);
  });

  it('is a no-op for an empty selection', () => {
    expect(isNoopDrop([], 0)).toBe(true);
  });
});
