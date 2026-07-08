// pngEncode.ts (WS3) — tiny, dependency-free PNG encoder for Node (no OffscreenCanvas). Produces an
// uncompressed (stored-block zlib/DEFLATE) 8-bit RGBA PNG that pdf-lib's `embedPng` decodes
// correctly (verified in pngEncode.test.ts). Used by exportPdf's blur/redaction bake passes, which
// run in Node tests via an injected fake rasterizer and therefore cannot use the browser-only
// OffscreenCanvas encoders in rasterizePage.ts.
import type { ImageDataLike } from './rasterCompare';

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const out = new Uint8Array(12 + len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + len, crc32(out.subarray(4, 8 + len)));
  return out;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

/** Zlib-wrap `raw` bytes using uncompressed ("stored") DEFLATE blocks (RFC1950/1951). */
function zlibStore(raw: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [];
  const MAX_BLOCK = 65535;
  let offset = 0;
  if (raw.length === 0) {
    blocks.push(Uint8Array.from([1, 0, 0, 0xff, 0xff])); // single empty final block
  }
  while (offset < raw.length) {
    const size = Math.min(MAX_BLOCK, raw.length - offset);
    const final = offset + size >= raw.length ? 1 : 0;
    const nlen = ~size & 0xffff;
    const header = Uint8Array.from([final, size & 0xff, (size >>> 8) & 0xff, nlen & 0xff, (nlen >>> 8) & 0xff]);
    blocks.push(header, raw.subarray(offset, offset + size));
    offset += size;
  }
  const header = Uint8Array.from([0x78, 0x01]); // zlib CMF/FLG (32K window, no preset dict)
  const trailer = new Uint8Array(4);
  new DataView(trailer.buffer).setUint32(0, adler32(raw));

  const total = header.length + blocks.reduce((n, b) => n + b.length, 0) + trailer.length;
  const out = new Uint8Array(total);
  let p = 0;
  out.set(header, p);
  p += header.length;
  for (const b of blocks) {
    out.set(b, p);
    p += b.length;
  }
  out.set(trailer, p);
  return out;
}

/** Encode an 8-bit RGBA buffer to an uncompressed PNG. Pure, Node-safe (no canvas dependency). */
export function encodePng(img: ImageDataLike): Uint8Array {
  const { width, height, data } = img;
  const stride = width * 4;
  // Each PNG scanline is prefixed with a 1-byte filter type; 0 = "None" (no prediction).
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(data.subarray(y * stride, y * stride + stride), rowStart + 1);
  }

  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type: RGBA
  ihdrData[10] = 0; // compression method
  ihdrData[11] = 0; // filter method
  ihdrData[12] = 0; // interlace: none

  const ihdr = chunk('IHDR', ihdrData);
  const idat = chunk('IDAT', zlibStore(raw));
  const iend = chunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(signature.length + ihdr.length + idat.length + iend.length);
  let p = 0;
  out.set(signature, p);
  p += signature.length;
  out.set(ihdr, p);
  p += ihdr.length;
  out.set(idat, p);
  p += idat.length;
  out.set(iend, p);
  return out;
}
