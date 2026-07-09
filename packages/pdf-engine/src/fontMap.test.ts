import { describe, expect, it } from 'vitest';
import { StandardFonts } from 'pdf-lib';
import { resolveFont } from './fontMap';

describe('resolveFont', () => {
  const cases: [family: 'sans' | 'serif' | 'mono', bold: boolean, italic: boolean, expected: StandardFonts][] = [
    ['sans', false, false, StandardFonts.Helvetica],
    ['sans', true, false, StandardFonts.HelveticaBold],
    ['sans', false, true, StandardFonts.HelveticaOblique],
    ['sans', true, true, StandardFonts.HelveticaBoldOblique],
    ['serif', false, false, StandardFonts.TimesRoman],
    ['serif', true, false, StandardFonts.TimesRomanBold],
    ['serif', false, true, StandardFonts.TimesRomanItalic],
    ['serif', true, true, StandardFonts.TimesRomanBoldItalic],
    ['mono', false, false, StandardFonts.Courier],
    ['mono', true, false, StandardFonts.CourierBold],
    ['mono', false, true, StandardFonts.CourierOblique],
    ['mono', true, true, StandardFonts.CourierBoldOblique],
  ];

  it.each(cases)('%s bold=%s italic=%s -> %s', (family, bold, italic, expected) => {
    expect(resolveFont(family, bold, italic)).toBe(expected);
  });
});
