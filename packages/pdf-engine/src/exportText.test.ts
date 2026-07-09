// exportText.test.ts (WS4) — round-trip: draw a TextObject with pdf-lib, reopen with pdf.js
// (legacy Node build, same pattern as exportPdf.redaction.test.ts), and confirm the exported text
// is REAL, selectable, positioned text — not a rasterized picture of text.
import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { TextObject } from '@pdfsuite/shared';
import { resolveFont } from './fontMap';
import { drawTextObject, type TextFontCtx } from './exportText';
import { extractPositionedText } from './textExtraction';

const STANDARD_FONT_DATA_URL = fileURLToPath(new URL('../../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url));

let idCounter = 0;
function makeId(): string {
  idCounter += 1;
  return `cccccccc-cccc-4ccc-8ccc-${idCounter.toString().padStart(12, '0')}`;
}

function baseText(overrides: Partial<TextObject> = {}): TextObject {
  return {
    id: makeId(),
    type: 'text',
    page: 0,
    bounds: { x: 20, y: 300, width: 200, height: 40 },
    content: 'Hello world',
    fontFamily: 'sans',
    fontSize: 14,
    bold: false,
    italic: false,
    color: '#000000',
    align: 'left',
    lineHeight: 1.2,
    opacity: 1,
    source: 'manual',
    ...overrides,
  };
}

async function getPdfjsDoc(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), standardFontDataUrl: STANDARD_FONT_DATA_URL });
  return task.promise;
}

/** Independent font-metrics helper (a throwaway doc, never saved) used only to compute EXPECTED
 * positions in assertions — kept separate from the ctx under test so tests don't just echo prod code. */
async function metricsFont(family: 'sans' | 'serif' | 'mono', bold: boolean, italic: boolean) {
  const d = await PDFDocument.create();
  return d.embedFont(resolveFont(family, bold, italic));
}

describe('drawTextObject — round trip', () => {
  it('exports real selectable text containing the string, at the expected top-down baseline', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const ctx: TextFontCtx = { doc, cache: new Map() };
    const obj = baseText();
    await drawTextObject(page, obj, ctx);
    const bytes = await doc.save();

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    await pdfjsDoc.destroy();

    expect(items.length).toBeGreaterThan(0);
    const joined = items.map((i) => i.str).join(' ');
    expect(joined).toContain('Hello');
    expect(joined).toContain('world');

    const font = await metricsFont('sans', false, false);
    const ascent = font.heightAtSize(obj.fontSize, { descender: false });
    const expectedBaselineY = obj.bounds.y + obj.bounds.height - ascent;
    for (const item of items) {
      expect(Math.abs(item.y - expectedBaselineY)).toBeLessThanOrEqual(2);
      expect(Math.abs(item.x - obj.bounds.x)).toBeLessThanOrEqual(2);
    }
  });

  it('center align offsets the line by (bounds.width - lineWidth) / 2', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const ctx: TextFontCtx = { doc, cache: new Map() };
    const obj = baseText({ align: 'center', content: 'Hi' });
    await drawTextObject(page, obj, ctx);
    const bytes = await doc.save();

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    await pdfjsDoc.destroy();

    expect(items.length).toBeGreaterThan(0);
    const font = await metricsFont('sans', false, false);
    const lineWidth = font.widthOfTextAtSize('Hi', obj.fontSize);
    const expectedX = obj.bounds.x + (obj.bounds.width - lineWidth) / 2;
    expect(Math.abs(items[0].x - expectedX)).toBeLessThanOrEqual(2);
  });

  it('right align offsets the line so it ends at bounds.x + bounds.width', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const ctx: TextFontCtx = { doc, cache: new Map() };
    const obj = baseText({ align: 'right', content: 'Hi' });
    await drawTextObject(page, obj, ctx);
    const bytes = await doc.save();

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    await pdfjsDoc.destroy();

    expect(items.length).toBeGreaterThan(0);
    const font = await metricsFont('sans', false, false);
    const lineWidth = font.widthOfTextAtSize('Hi', obj.fontSize);
    const expectedX = obj.bounds.x + obj.bounds.width - lineWidth;
    expect(Math.abs(items[0].x - expectedX)).toBeLessThanOrEqual(2);
  });

  it("splits on '\\n' into two lines advanced by fontSize*lineHeight", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 500]);
    const ctx: TextFontCtx = { doc, cache: new Map() };
    const obj = baseText({
      content: 'Line one\nLine two',
      bounds: { x: 20, y: 300, width: 200, height: 80 },
    });
    await drawTextObject(page, obj, ctx);
    const bytes = await doc.save();

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    await pdfjsDoc.destroy();

    const ys = Array.from(new Set(items.map((i) => Math.round(i.y * 100) / 100))).sort((a, b) => b - a);
    expect(ys.length).toBe(2);
    const advance = ys[0] - ys[1];
    expect(Math.abs(advance - obj.fontSize * obj.lineHeight)).toBeLessThanOrEqual(0.5);
  });

  it('caches one embedded font per StandardFonts key across multiple draws', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const ctx: TextFontCtx = { doc, cache: new Map() };
    await drawTextObject(page, baseText({ content: 'A' }), ctx);
    await drawTextObject(page, baseText({ content: 'B', bounds: { x: 20, y: 200, width: 100, height: 20 } }), ctx);
    expect(ctx.cache.size).toBe(1);
    expect(ctx.cache.has(StandardFonts.Helvetica)).toBe(true);
  });

  it('applies opacity to the drawn text without throwing', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const ctx: TextFontCtx = { doc, cache: new Map() };
    await expect(drawTextObject(page, baseText({ opacity: 0.4 }), ctx)).resolves.not.toThrow();
  });
});
