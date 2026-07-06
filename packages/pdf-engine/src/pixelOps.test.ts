import { describe, expect, it } from 'vitest';
import { applyRedactionFill, boxBlur } from './pixelOps';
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
