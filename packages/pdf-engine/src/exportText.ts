// exportText.ts (WS4) — draws a TextObject as REAL, selectable PDF text (never rasterized).
// Baseline math (docs/architecture/03-editor-expansion.md §4.2, top-down layout): the text box is
// anchored at its TOP (`bounds.y + bounds.height`); line i's baseline steps down by the font's
// ascent for the first line, then by `fontSize * lineHeight` per subsequent line — matching how a
// text editor lays out a top-anchored box rather than a single PDF baseline offset.
import { PDFDocument, PDFPage, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import type { TextObject } from '@pdfsuite/shared';
import { resolveFont } from './fontMap';

/** Caches one embedded PDFFont per Standard-14 key, scoped to a single export's PDFDocument. Build
 * once per export (in exportPdf.ts) and pass to every drawTextObject call. */
export interface TextFontCtx {
  doc: PDFDocument;
  cache: Map<StandardFonts, PDFFont>;
}

async function getFont(ctx: TextFontCtx, key: StandardFonts): Promise<PDFFont> {
  let font = ctx.cache.get(key);
  if (!font) {
    font = await ctx.doc.embedFont(key);
    ctx.cache.set(key, font);
  }
  return font;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!m) throw new Error(`Invalid color: ${hex}`);
  return { r: parseInt(m[1], 16) / 255, g: parseInt(m[2], 16) / 255, b: parseInt(m[3], 16) / 255 };
}

/** Draw a manual/OCR text object as real vector text. `\n` in `content` splits into lines. */
export async function drawTextObject(page: PDFPage, o: TextObject, ctx: TextFontCtx): Promise<void> {
  const fontKey = resolveFont(o.fontFamily, o.bold, o.italic);
  const font = await getFont(ctx, fontKey);
  const { r, g, b } = hexToRgb(o.color);
  const ascent = font.heightAtSize(o.fontSize, { descender: false });
  const top = o.bounds.y + o.bounds.height;
  const lines = o.content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length === 0) continue; // no glyphs to draw, but the line still occupies vertical space
    const baseline = top - ascent - i * o.fontSize * o.lineHeight;
    const lineWidth = font.widthOfTextAtSize(line, o.fontSize);
    let x = o.bounds.x;
    if (o.align === 'center') x = o.bounds.x + (o.bounds.width - lineWidth) / 2;
    else if (o.align === 'right') x = o.bounds.x + o.bounds.width - lineWidth;
    page.drawText(line, {
      x,
      y: baseline,
      size: o.fontSize,
      font,
      color: rgb(r, g, b),
      opacity: o.opacity,
    });
  }
}
