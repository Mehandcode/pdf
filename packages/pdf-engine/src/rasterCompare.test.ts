import { describe, expect, it } from 'vitest';
import { pixelDelta, type ImageDataLike } from './rasterCompare';

function solidImage(width: number, height: number, rgb: [number, number, number]): ImageDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

function withPixel(img: ImageDataLike, x: number, y: number, rgb: [number, number, number]): ImageDataLike {
  const data = new Uint8ClampedArray(img.data);
  const o = (y * img.width + x) * 4;
  data[o] = rgb[0];
  data[o + 1] = rgb[1];
  data[o + 2] = rgb[2];
  data[o + 3] = 255;
  return { width: img.width, height: img.height, data };
}

describe('pixelDelta — synthetic ImageData', () => {
  it('identical images -> zero mismatches', async () => {
    const a = solidImage(8, 8, [255, 255, 255]);
    const b = solidImage(8, 8, [255, 255, 255]);
    const result = await pixelDelta(a, b);
    expect(result.mismatched).toBe(0);
    expect(result.ratio).toBe(0);
    expect(result.total).toBe(64);
  });

  it('a 2x2 differing block lights up exactly those (denoise-surviving) mask pixels', async () => {
    const a = solidImage(8, 8, [255, 255, 255]);
    let b = solidImage(8, 8, [255, 255, 255]);
    // a 2x2 black block at (3,3)-(4,4): each mismatched pixel has >=1 mismatched neighbour, so it
    // survives the single-pass 4-neighbour denoise.
    for (const [dx, dy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      b = withPixel(b, 3 + dx, 3 + dy, [0, 0, 0]);
    }
    const result = await pixelDelta(a, b, { denoise: true });
    expect(result.mismatched).toBe(4);
    // verify the mask is tinted at exactly those 4 pixel positions
    for (const [dx, dy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      const idx = ((3 + dy) * 8 + (3 + dx)) * 4;
      expect(result.mask.data[idx]).toBe(248);
      expect(result.mask.data[idx + 1]).toBe(81);
      expect(result.mask.data[idx + 2]).toBe(73);
      expect(result.mask.data[idx + 3]).toBe(160);
    }
    // untouched pixel stays fully transparent
    expect(result.mask.data[0]).toBe(0);
    expect(result.mask.data[3]).toBe(0);
  });

  it('sub-tolerance noise is not flagged as a mismatch', async () => {
    const a = solidImage(4, 4, [200, 200, 200]);
    const b = withPixel(a, 1, 1, [210, 200, 200]); // delta 10, below default tolerance 32
    const result = await pixelDelta(a, b);
    expect(result.mismatched).toBe(0);
  });

  it('an over-tolerance single-pixel difference is denoised away (isolated speckle)', async () => {
    const a = solidImage(6, 6, [255, 255, 255]);
    const b = withPixel(a, 3, 3, [0, 0, 0]); // isolated, no mismatched neighbours
    const result = await pixelDelta(a, b, { denoise: true });
    expect(result.mismatched).toBe(0);
  });

  it('denoise:false keeps an isolated single-pixel mismatch', async () => {
    const a = solidImage(6, 6, [255, 255, 255]);
    const b = withPixel(a, 3, 3, [0, 0, 0]);
    const result = await pixelDelta(a, b, { denoise: false });
    expect(result.mismatched).toBe(1);
  });

  it('throws on mismatched image dimensions', async () => {
    const a = solidImage(4, 4, [0, 0, 0]);
    const b = solidImage(4, 5, [0, 0, 0]);
    await expect(pixelDelta(a, b)).rejects.toThrow();
  });
});
