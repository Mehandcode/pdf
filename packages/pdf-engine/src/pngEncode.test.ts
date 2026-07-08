import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { encodePng } from './pngEncode';

function makeImage(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7) % 256;
  return data;
}

describe('encodePng', () => {
  it('emits a valid PNG signature + IHDR with the correct dimensions', () => {
    const w = 4;
    const h = 3;
    const png = encodePng({ width: w, height: h, data: makeImage(w, h) });
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR chunk starts right after the signature: length(4) + 'IHDR'(4) + width(4) + height(4) + ...
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(String.fromCharCode(png[12], png[13], png[14], png[15])).toBe('IHDR');
    expect(view.getUint32(16)).toBe(w);
    expect(view.getUint32(20)).toBe(h);
    expect(png[24]).toBe(8); // bit depth
    expect(png[25]).toBe(6); // color type RGBA
  });

  it('IDAT inflates (standard zlib/DEFLATE) back to the exact filtered scanlines', () => {
    const w = 5;
    const h = 4;
    const data = makeImage(w, h);
    const png = encodePng({ width: w, height: h, data });

    // Locate the IDAT chunk.
    let offset = 8;
    let idat: Uint8Array | undefined;
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    while (offset < png.length) {
      const len = view.getUint32(offset);
      const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7]);
      if (type === 'IDAT') idat = png.subarray(offset + 8, offset + 8 + len);
      offset += 12 + len;
    }
    expect(idat).toBeDefined();
    const inflated = inflateSync(Buffer.from(idat!));

    const stride = w * 4;
    const expectedRaw = new Uint8Array((stride + 1) * h);
    for (let y = 0; y < h; y++) {
      expectedRaw[y * (stride + 1)] = 0;
      expectedRaw.set(data.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
    }
    expect(new Uint8Array(inflated)).toEqual(expectedRaw);
  });

  it('is accepted by pdf-lib embedPng and reports the correct width/height', async () => {
    const w = 6;
    const h = 5;
    const png = encodePng({ width: w, height: h, data: makeImage(w, h) });
    const doc = await PDFDocument.create();
    const img = await doc.embedPng(png);
    expect(img.width).toBe(w);
    expect(img.height).toBe(h);
  });

  it('handles a fully-opaque 1x1 image', async () => {
    const png = encodePng({ width: 1, height: 1, data: Uint8ClampedArray.from([10, 20, 30, 255]) });
    const doc = await PDFDocument.create();
    const img = await doc.embedPng(png);
    expect(img.width).toBe(1);
    expect(img.height).toBe(1);
  });
});
