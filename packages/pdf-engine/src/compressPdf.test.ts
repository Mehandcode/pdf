import { describe, expect, it, vi } from 'vitest';
import { PDFDict, PDFDocument, PDFName, degrees } from 'pdf-lib';
import type { PageRasterizer } from './exportPdf';
import type { ImageDataLike } from './rasterCompare';
import { compressPdfAggressive, compressPdfTidy, estimateAggressiveSizeBytes } from './compressPdf';

async function makePdfWithMetadata(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]);
  doc.addPage([300, 400]);
  doc.setTitle('Confidential Draft — Internal Only');
  doc.setAuthor('Some Author');
  doc.setProducer('SomeProducer 9.9.9 with a long identifying string');
  return doc.save();
}

describe('compressPdfTidy', () => {
  it('re-parses, preserves the page count, and reports before/after sizes', async () => {
    const input = await makePdfWithMetadata();
    const { bytes, beforeBytes, afterBytes } = await compressPdfTidy(input);
    const out = await PDFDocument.load(bytes);
    expect(out.getPageCount()).toBe(2);
    expect(beforeBytes).toBe(input.length);
    expect(afterBytes).toBe(bytes.length);
  });

  it('strips metadata (title/author cleared)', async () => {
    const input = await makePdfWithMetadata();
    const { bytes } = await compressPdfTidy(input);
    const out = await PDFDocument.load(bytes);
    expect(out.getTitle() ?? '').toBe('');
    expect(out.getAuthor() ?? '').toBe('');
  });
});

// A tiny (632-byte) REAL baseline JPEG — a 2x2 solid-color image encoded via Pillow. pdf-lib's
// embedJpg only parses the JPEG header (SOF marker) to pull width/height/colorspace; it never
// decodes pixel data, but it DOES require a well-formed header, so garbage bytes throw. This
// fixture is real, valid JPEG bytes rather than a fabricated header.
const TINY_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDOooorjPoz/9k=';

function tinyJpegBytes(): Uint8Array {
  return Uint8Array.from(atob(TINY_JPEG_BASE64), (c) => c.charCodeAt(0));
}

/** Deterministic fake rasterizer: ignores the actual bytes, reports fixed dims matching the
 * (unrotated) source page geometry — mirrors the fakeRasterize pattern in
 * exportPdf.redaction.test.ts, sized off the SAME source doc used by the test below. */
function makeFakeRasterizer(): PageRasterizer {
  return vi.fn(async (pdfBytes: Uint8Array, pageIndex: number) => {
    const doc = await PDFDocument.load(pdfBytes);
    const page = doc.getPage(pageIndex);
    const { width, height } = page.getSize();
    const data = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    const rotation = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
    return { img: { width: 4, height: 4, data } as ImageDataLike, widthPt: width, heightPt: height, rotation };
  });
}

async function makeMultiPagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]);
  doc.addPage([200, 250]);
  return doc.save();
}

describe('compressPdfAggressive', () => {
  it('rasterizes each page to JPEG and embeds it, preserving page count and page sizes', async () => {
    const input = await makeMultiPagePdf();
    const rasterize = makeFakeRasterizer();
    const encodeJpeg = vi.fn(async (_img: ImageDataLike, _quality: number) => tinyJpegBytes());

    const out = await compressPdfAggressive(input, { dpi: 150, quality: 0.5, rasterize, encodeJpeg });

    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 300, height: 400 });
    expect(doc.getPage(1).getSize()).toEqual({ width: 200, height: 250 });
    expect(rasterize).toHaveBeenCalledTimes(2);
    expect(encodeJpeg).toHaveBeenCalledTimes(2);
    expect(encodeJpeg.mock.calls[0][1]).toBe(0.5);
  });

  it('each output page contains only image content — no text, no /Font resources', async () => {
    const input = await makeMultiPagePdf();
    const rasterize = makeFakeRasterizer();
    const encodeJpeg = async () => tinyJpegBytes();

    const out = await compressPdfAggressive(input, { rasterize, encodeJpeg });
    const doc = await PDFDocument.load(out);
    for (let i = 0; i < doc.getPageCount(); i++) {
      const resources = doc.getPage(i).node.Resources();
      const fonts = resources?.lookup(PDFName.of('Font'), PDFDict);
      expect(fonts?.keys().length ?? 0).toBe(0);
      const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict);
      expect(xobjects).toBeDefined();
      expect(xobjects!.keys().length).toBe(1);
    }
  });

  it('reports {done,total} progress per page and defaults dpi/quality', async () => {
    const input = await makeMultiPagePdf();
    const rasterize = makeFakeRasterizer();
    const encodeJpeg = async () => tinyJpegBytes();
    const progress: { done: number; total: number }[] = [];

    await compressPdfAggressive(input, { rasterize, encodeJpeg, onProgress: (p) => progress.push(p) });

    expect(progress).toEqual([
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
  });

  it('a rotated (/Rotate 90) page survives aggressive compression with the correct orientation', async () => {
    // Same convention as exportPdf's redaction flatten (see the redaction rotated-page test):
    // the rasterizer bakes the effective rotation into the bitmap and reports SWAPPED widthPt/
    // heightPt, and the output page is built at that rendered orientation with /Rotate 0 —
    // visually identical to the rotated source.
    const doc = await PDFDocument.create();
    const p = doc.addPage([300, 400]);
    p.setRotation(degrees(90));
    const input = await doc.save();

    // Rotation-aware fake rasterizer (mirrors exportPdf.redaction.test.ts's fakeRasterize).
    const rasterize: PageRasterizer = vi.fn(async (pdfBytes: Uint8Array, pageIndex: number, dpi: number) => {
      const d = await PDFDocument.load(pdfBytes);
      const page = d.getPage(pageIndex);
      const { width, height } = page.getSize();
      const rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
      const [widthPt, heightPt] = rot === 90 || rot === 270 ? [height, width] : [width, height];
      const scale = dpi / 72;
      const w = Math.max(1, Math.round(widthPt * scale));
      const h = Math.max(1, Math.round(heightPt * scale));
      return { img: { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }, widthPt, heightPt, rotation: rot };
    });
    const encodeJpeg = async () => tinyJpegBytes();

    const out = await compressPdfAggressive(input, { rasterize, encodeJpeg });
    const outDoc = await PDFDocument.load(out);
    expect(outDoc.getPageCount()).toBe(1);
    const outPage = outDoc.getPage(0);
    expect(outPage.getSize()).toEqual({ width: 400, height: 300 }); // rendered (swapped) orientation
    expect(outPage.getRotation().angle % 360).toBe(0); // rotation baked into the bitmap, /Rotate 0
  });

  it('rejects with CANCELLED when the signal is already aborted', async () => {
    const input = await makeMultiPagePdf();
    const rasterize = makeFakeRasterizer();
    const encodeJpeg = async () => tinyJpegBytes();
    const controller = new AbortController();
    controller.abort();

    await expect(
      compressPdfAggressive(input, { rasterize, encodeJpeg, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('estimateAggressiveSizeBytes', () => {
  it('computes the exact documented heuristic for a known input', () => {
    // One 72x72pt page at 72 DPI -> 72x72 px = 5184 px. quality 0.5 -> bpp = 0.4 + 1.6*0.5 = 1.2.
    // bytes = 5184 * 1.2 / 8 = 777.6, + 2048 overhead = 2825.6 -> rounds to 2826.
    const estimate = estimateAggressiveSizeBytes({
      pageSizesPt: [{ width: 72, height: 72 }],
      dpi: 72,
      quality: 0.5,
    });
    expect(estimate).toBe(2826);
  });

  it('sums per-page contributions (overhead applied per page)', () => {
    // Two identical pages: 2 * 2825.6 = 5651.2 -> rounds (once, at the end) to 5651.
    const two = estimateAggressiveSizeBytes({
      pageSizesPt: [
        { width: 72, height: 72 },
        { width: 72, height: 72 },
      ],
      dpi: 72,
      quality: 0.5,
    });
    expect(two).toBe(5651);
  });

  it('is monotonically increasing in dpi', () => {
    const sizes = [{ width: 612, height: 792 }];
    let prev = -1;
    for (const dpi of [150, 200, 250, 300]) {
      const est = estimateAggressiveSizeBytes({ pageSizesPt: sizes, dpi, quality: 0.7 });
      expect(est).toBeGreaterThan(prev);
      prev = est;
    }
  });

  it('is monotonically increasing in quality', () => {
    const sizes = [{ width: 612, height: 792 }];
    let prev = -1;
    for (const quality of [0.1, 0.4, 0.7, 1]) {
      const est = estimateAggressiveSizeBytes({ pageSizesPt: sizes, dpi: 150, quality });
      expect(est).toBeGreaterThan(prev);
      prev = est;
    }
  });

  it('returns 0 for an empty page list', () => {
    expect(estimateAggressiveSizeBytes({ pageSizesPt: [], dpi: 150, quality: 0.7 })).toBe(0);
  });
});
