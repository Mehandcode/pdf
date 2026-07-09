import { describe, expect, it } from 'vitest';
import { boundsToPx, type PageRotation } from './bakeGeometry';
import {
  estimateFontSize,
  groupWordsIntoLines,
  wordBoxToPdfRect,
  type OcrWord,
} from './ocrGeometry';

function word(text: string, x0: number, y0: number, x1: number, y1: number, confidence = 90): OcrWord {
  return { text, confidence, bbox: { x0, y0, x1, y1 } };
}

describe('wordBoxToPdfRect', () => {
  it('flips a top-left-origin pixel bbox into a lower-left-origin PDF-point rect, dividing by renderScale (rotation 0)', () => {
    // renderScale 2 (144dpi render of a 72dpi page); page is 612x792pt (rotation 0 doesn't consult width).
    const rect = wordBoxToPdfRect({ x0: 100, y0: 50, x1: 200, y1: 80 }, 2, 612, 792);
    expect(rect.x).toBeCloseTo(50, 6); // 100/2
    expect(rect.width).toBeCloseTo(50, 6); // (200-100)/2
    expect(rect.height).toBeCloseTo(15, 6); // (80-50)/2
    // top of the glyph box sits 25pt below the page top (50/2); PDF y (bottom of rect) = 792-25-15
    expect(rect.y).toBeCloseTo(752, 6);
  });

  it('is a no-op on scale/offset at renderScale=1, bbox flush with page top', () => {
    const rect = wordBoxToPdfRect({ x0: 0, y0: 0, x1: 10, y1: 20 }, 1, 100, 100);
    expect(rect).toEqual({ x: 0, y: 80, width: 10, height: 20 });
  });

  it('clamps a zero-area (degenerate) bbox to a minimum positive size', () => {
    const rect = wordBoxToPdfRect({ x0: 10, y0: 10, x1: 10, y1: 10 }, 1, 100, 100);
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
  });

  // Round-trip against `boundsToPx` (bakeGeometry.ts) — that function's forward mapping is
  // documented as empirically verified against the real pdf.js viewport, so inverting it here and
  // getting the original raw-frame rect back is strong evidence `wordBoxToPdfRect`'s per-rotation
  // formulas are the correct inverse, for all four rotations including a non-square page (width !=
  // height, so a transposition bug would show up as a mismatch, not accidentally cancel out).
  describe('inverts boundsToPx exactly (raw-frame rect -> rotated-frame px -> raw-frame rect), non-square page', () => {
    const pageWidthPt = 300;
    const pageHeightPt = 400;
    const raw = { x: 40, y: 60, width: 90, height: 25 }; // integer pt rect, dpi=72 keeps px exact
    const dpi = 72; // renderScale 1 — floor/ceil in boundsToPx is then a no-op on integer input

    const cases: PageRotation[] = [0, 90, 180, 270];
    for (const rotation of cases) {
      it(`rotation ${rotation}`, () => {
        const swap = rotation === 90 || rotation === 270;
        const bitmapWidthPx = swap ? pageHeightPt : pageWidthPt;
        const bitmapHeightPx = swap ? pageWidthPt : pageHeightPt;
        const px = boundsToPx(raw, pageWidthPt, pageHeightPt, rotation, dpi, bitmapWidthPx, bitmapHeightPx);
        const bbox = { x0: px.x, y0: px.y, x1: px.x + px.width, y1: px.y + px.height };
        const back = wordBoxToPdfRect(bbox, 1, pageWidthPt, pageHeightPt, rotation);
        expect(back.x).toBeCloseTo(raw.x, 6);
        expect(back.y).toBeCloseTo(raw.y, 6);
        expect(back.width).toBeCloseTo(raw.width, 6);
        expect(back.height).toBeCloseTo(raw.height, 6);
      });
    }
  });
});

describe('estimateFontSize', () => {
  it('estimates ~0.75x the point-space box height', () => {
    // renderScale 2 -> 20px is 10pt tall -> ~7.5pt font
    expect(estimateFontSize(20, 2)).toBeCloseTo(7.5, 6);
  });

  it('clamps to the 4pt floor for tiny boxes', () => {
    expect(estimateFontSize(1, 10)).toBe(4);
  });

  it('clamps to the 200pt ceiling for huge boxes', () => {
    expect(estimateFontSize(1000, 1)).toBe(200);
  });
});

describe('groupWordsIntoLines', () => {
  it('returns [] for an empty word list', () => {
    expect(groupWordsIntoLines([], 1, 612, 792)).toEqual([]);
  });

  it('groups a single word into a single line', () => {
    const lines = groupWordsIntoLines([word('Hello', 0, 0, 40, 20, 95)], 1, 612, 792);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('Hello');
    expect(lines[0].confidence).toBe(95);
  });

  it('clusters two vertically-overlapping words on the same line, ordered left-to-right, and splits a vertically distant word onto a second line', () => {
    // Two-line synthetic fixture, renderScale=1, 792pt-tall page:
    //  line 1 (top,   y0=100..120): "Hello" then "World" to its right
    //  line 2 (below, y0=140..160): "Second" "line"
    const words: OcrWord[] = [
      word('World', 60, 102, 110, 122, 80),
      word('Hello', 0, 100, 50, 120, 90),
      word('line', 60, 142, 100, 162, 70),
      word('Second', 0, 140, 55, 160, 85),
    ];
    const lines = groupWordsIntoLines(words, 1, 612, 792);
    expect(lines).toHaveLength(2);
    expect(lines[0].text).toBe('Hello World');
    expect(lines[1].text).toBe('Second line');
  });

  it('unions word rects into the line bounds', () => {
    const words: OcrWord[] = [word('Hello', 0, 100, 50, 120, 90), word('World', 60, 100, 110, 120, 90)];
    const lines = groupWordsIntoLines(words, 1, 612, 792);
    expect(lines[0].bounds.x).toBeCloseTo(0, 6);
    expect(lines[0].bounds.width).toBeCloseTo(110, 6); // union spans x=0..110
  });

  it('uses the minimum of its words confidences (conservative)', () => {
    const words: OcrWord[] = [word('Hello', 0, 100, 50, 120, 90), word('World', 60, 100, 110, 120, 40)];
    const lines = groupWordsIntoLines(words, 1, 612, 792);
    expect(lines[0].confidence).toBe(40);
  });
});
