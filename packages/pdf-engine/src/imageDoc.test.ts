import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { wrapImageAsPdf } from './imageDoc';

// A minimal valid 1x1 PNG (red pixel).
const PNG_1x1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);

describe('wrapImageAsPdf', () => {
  it('wraps a PNG into a single-page PDF sized to the image', async () => {
    const pdfBytes = await wrapImageAsPdf(PNG_1x1, 'image/png');
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect(width).toBe(1);
    expect(height).toBe(1);
  });

  it('produces bytes that re-parse as a valid PDF', async () => {
    const pdfBytes = await wrapImageAsPdf(PNG_1x1, 'image/png');
    // A PDF starts with "%PDF-".
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
  });
});
