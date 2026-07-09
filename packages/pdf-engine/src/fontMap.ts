// fontMap.ts (WS4, pure) — resolve a DocObject text style to a pdf-lib Standard-14 font key.
// Embedded custom fonts (fontkit) are a later additive concern — NOT in scope here
// (03-editor-expansion.md §4.2).
import { StandardFonts } from 'pdf-lib';
import type { FontFamily } from '@pdfsuite/shared';

type Style = 'normal' | 'bold' | 'italic' | 'boldItalic';

const FONT_MAP: Record<FontFamily, Record<Style, StandardFonts>> = {
  sans: {
    normal: StandardFonts.Helvetica,
    bold: StandardFonts.HelveticaBold,
    italic: StandardFonts.HelveticaOblique,
    boldItalic: StandardFonts.HelveticaBoldOblique,
  },
  serif: {
    normal: StandardFonts.TimesRoman,
    bold: StandardFonts.TimesRomanBold,
    italic: StandardFonts.TimesRomanItalic,
    boldItalic: StandardFonts.TimesRomanBoldItalic,
  },
  mono: {
    normal: StandardFonts.Courier,
    bold: StandardFonts.CourierBold,
    italic: StandardFonts.CourierOblique,
    boldItalic: StandardFonts.CourierBoldOblique,
  },
};

/** Map a text object's family/bold/italic to one of the 12 Standard-14 Helvetica/Times/Courier keys. */
export function resolveFont(family: FontFamily, bold: boolean, italic: boolean): StandardFonts {
  const style: Style = bold && italic ? 'boldItalic' : bold ? 'bold' : italic ? 'italic' : 'normal';
  return FONT_MAP[family][style];
}
