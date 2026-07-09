import { describe, expect, it } from 'vitest';
import { applyRedactionFill, boxBlur, rotateImageData } from './pixelOps';
import type { ImageDataLike } from './rasterCompare';

function makeImg(width: number, height: number, fill = 0): ImageDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(fill);
  for (let i = 3; i < data.length; i += 4) data[i] = 255; // opaque
  return { data, width, height };
}

function px(img: ImageDataLike, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

describe('applyRedactionFill', () => {
  it('overwrites exactly the pixels inside the rect and leaves the rest', () => {
    const img = makeImg(3, 3, 200);
    applyRedactionFill(img, [{ x: 1, y: 1, width: 1, height: 1 }], '#000000');
    expect(px(img, 1, 1)).toEqual([0, 0, 0, 255]); // filled
    expect(px(img, 0, 0)).toEqual([200, 200, 200, 255]); // untouched
    expect(px(img, 2, 2)).toEqual([200, 200, 200, 255]);
  });

  it('applies the given color', () => {
    const img = makeImg(2, 2, 0);
    applyRedactionFill(img, [{ x: 0, y: 0, width: 2, height: 2 }], '#112233');
    expect(px(img, 0, 0)).toEqual([0x11, 0x22, 0x33, 255]);
  });

  it('clamps a rect that exceeds the image bounds', () => {
    const img = makeImg(2, 2, 100);
    applyRedactionFill(img, [{ x: -5, y: -5, width: 20, height: 20 }], '#000000');
    expect(px(img, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(px(img, 1, 1)).toEqual([0, 0, 0, 255]);
  });
});

describe('rotateImageData', () => {
  /** 2x3 image whose red channel encodes the pixel index: (x,y) -> y*2+x. */
  function makeIndexed(): ImageDataLike {
    const img = makeImg(2, 3, 0);
    for (let y = 0; y < 3; y++) for (let x = 0; x < 2; x++) img.data[(y * 2 + x) * 4] = y * 2 + x;
    return img;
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

  it('0 is the identity (same buffer contents, same dims)', () => {
    const out = rotateImageData(makeIndexed(), 0);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    expect(reds(out)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it('90 CW: left column becomes top row reversed; dims swap', () => {
    const out = rotateImageData(makeIndexed(), 90);
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect(reds(out)).toEqual([
      [4, 2, 0],
      [5, 3, 1],
    ]);
  });

  it('180: full reversal, dims kept', () => {
    const out = rotateImageData(makeIndexed(), 180);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    expect(reds(out)).toEqual([
      [5, 4],
      [3, 2],
      [1, 0],
    ]);
  });

  it('270 CW (= 90 CCW): right column becomes top row; dims swap', () => {
    const out = rotateImageData(makeIndexed(), 270);
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect(reds(out)).toEqual([
      [1, 3, 5],
      [0, 2, 4],
    ]);
  });

  it('90 then 270 round-trips to the identity', () => {
    const back = rotateImageData(rotateImageData(makeIndexed(), 90), 270);
    expect(reds(back)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it('preserves all four channels, not just red', () => {
    const img = makeImg(1, 2, 0);
    img.data.set([10, 20, 30, 255], 0); // (0,0)
    img.data.set([40, 50, 60, 128], 4); // (0,1)
    const out = rotateImageData(img, 90); // 2x1: old bottom (0,1) -> new (0,0)
    expect(Array.from(out.data.subarray(0, 4))).toEqual([40, 50, 60, 128]);
    expect(Array.from(out.data.subarray(4, 8))).toEqual([10, 20, 30, 255]);
  });
});

describe('boxBlur', () => {
  it('radius 0 is the identity', () => {
    const img = makeImg(3, 1, 0);
    img.data[4] = 255; // middle pixel red channel
    const before = Array.from(img.data);
    boxBlur(img, 0);
    expect(Array.from(img.data)).toEqual(before);
  });

  it('averages a 1-D window (radius 1)', () => {
    // 3x1 grayscale: red channels [0, 255, 0].
    const img = makeImg(3, 1, 0);
    img.data[0] = 0;
    img.data[4] = 255;
    img.data[8] = 0;
    boxBlur(img, 1);
    // middle averages all three: 255/3 = 85
    expect(px(img, 1, 0)[0]).toBe(85);
    // edges average their 2-pixel window: (0+255)/2 = 127.5 (rounds to 127 or 128)
    expect([127, 128]).toContain(px(img, 0, 0)[0]);
    expect([127, 128]).toContain(px(img, 2, 0)[0]);
  });
});
