// rasterizePage.test.ts — unit tests for the PURE helper in rasterizePage.ts (cropImageData).
// The OffscreenCanvas/pdf.js rendering paths in the same module are browser-only and covered by
// Playwright e2e (see the module header); they cannot run under the Node harness.
import { describe, expect, it } from 'vitest';
import type { ImageDataLike } from './rasterCompare';
import { cropImageData } from './rasterizePage';

/** 4x4 image whose red channel encodes the pixel index (x,y) -> y*4+x; alpha 255. */
function makeIndexed(): ImageDataLike {
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const i = (y * 4 + x) * 4;
      data[i] = y * 4 + x;
      data[i + 3] = 255;
    }
  }
  return { data, width: 4, height: 4 };
}

function reds(img: ImageDataLike): number[][] {
  const rows: number[][] = [];
  for (let y = 0; y < img.height; y++) {
    const row: number[] = [];
    for (let x = 0; x < img.width; x++) row.push(img.data[(y * img.width + x) * 4]);
    rows.push(row);
  }
  return rows;
}

describe('cropImageData', () => {
  it('extracts an interior sub-rectangle with exact pixels', () => {
    const out = cropImageData(makeIndexed(), 1, 1, 2, 2);
    expect(out.width).toBe(2);
    expect(out.height).toBe(2);
    expect(reds(out)).toEqual([
      [5, 6],
      [9, 10],
    ]);
  });

  it('copies all four channels', () => {
    const img = makeIndexed();
    const i = (1 * 4 + 1) * 4; // pixel (1,1)
    img.data[i + 1] = 77; // g
    img.data[i + 2] = 88; // b
    img.data[i + 3] = 99; // a
    const out = cropImageData(img, 1, 1, 1, 1);
    expect(Array.from(out.data)).toEqual([5, 77, 88, 99]);
  });

  it('clamps a crop overhanging the LEFT edge', () => {
    const out = cropImageData(makeIndexed(), -2, 0, 4, 1);
    expect(out.width).toBe(2); // -2..2 clamped to 0..2
    expect(out.height).toBe(1);
    expect(reds(out)).toEqual([[0, 1]]);
  });

  it('clamps a crop overhanging the TOP edge', () => {
    const out = cropImageData(makeIndexed(), 0, -3, 1, 4);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1); // -3..1 clamped to 0..1
    expect(reds(out)).toEqual([[0]]);
  });

  it('clamps a crop overhanging the RIGHT edge', () => {
    const out = cropImageData(makeIndexed(), 3, 0, 5, 1);
    expect(out.width).toBe(1); // 3..8 clamped to 3..4
    expect(reds(out)).toEqual([[3]]);
  });

  it('clamps a crop overhanging the BOTTOM edge', () => {
    const out = cropImageData(makeIndexed(), 0, 3, 1, 5);
    expect(out.height).toBe(1); // 3..8 clamped to 3..4
    expect(reds(out)).toEqual([[12]]);
  });

  it('returns a zero-size image when the crop is fully outside', () => {
    const out = cropImageData(makeIndexed(), 10, 10, 3, 3);
    expect(out.width).toBe(0);
    expect(out.height).toBe(0);
    expect(out.data.length).toBe(0);
  });
});
