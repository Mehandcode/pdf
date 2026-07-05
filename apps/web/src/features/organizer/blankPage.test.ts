import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildBlankPagePdf } from './blankPage';

describe('buildBlankPagePdf', () => {
  it('produces bytes pdf-lib can load as a single-page document at the given size', async () => {
    const bytes = buildBlankPagePdf(612, 792);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    const page = doc.getPage(0);
    expect(page.getWidth()).toBe(612);
    expect(page.getHeight()).toBe(792);
  });

  it('supports custom page sizes', async () => {
    const bytes = buildBlankPagePdf(300, 400);
    const doc = await PDFDocument.load(bytes);
    const page = doc.getPage(0);
    expect(page.getWidth()).toBe(300);
    expect(page.getHeight()).toBe(400);
  });
});
