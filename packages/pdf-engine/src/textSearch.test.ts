import { describe, expect, it } from 'vitest';
import type { PositionedItem } from './textExtraction';
import { findTextMatches } from './textSearch';

function item(str: string, x = 0, y = 100, w = 10, h = 12): PositionedItem {
  return { str, x, y, w, h };
}

describe('findTextMatches', () => {
  it('returns [] for an empty query', () => {
    expect(findTextMatches([item('hello')], '')).toEqual([]);
  });

  it('returns [] for a page with no text', () => {
    expect(findTextMatches([], 'x')).toEqual([]);
  });

  it('is case-insensitive', () => {
    const matches = findTextMatches([item('Hello World')], 'WORLD');
    expect(matches).toHaveLength(1);
    expect(matches[0].itemIndex).toBe(0);
    expect(matches[0].charOffset).toBe(6);
  });

  it('finds multiple non-overlapping matches within one item', () => {
    const matches = findTextMatches([item('abcabc')], 'abc');
    expect(matches).toHaveLength(2);
    expect(matches.map((m) => m.charOffset)).toEqual([0, 3]);
  });

  it('matches spanning two items produce one rect per item', () => {
    // "foo" + joiner space + "bar" => "foo bar". Query "o ba" spans both items.
    const matches = findTextMatches([item('foo', 0), item('bar', 40)], 'o ba');
    expect(matches).toHaveLength(1);
    expect(matches[0].rects).toHaveLength(2); // the joiner space yields no rect
    expect(matches[0].itemIndex).toBe(0);
  });

  it('slices sub-item x extents proportionally', () => {
    // item "abcd" at x=0 width=40 => each char is 10 wide. Match "bc" => x 10..30.
    const [m] = findTextMatches([item('abcd', 0, 100, 40, 12)], 'bc');
    expect(m.rects).toHaveLength(1);
    expect(m.rects[0].x).toBeCloseTo(10, 6);
    expect(m.rects[0].width).toBeCloseTo(20, 6);
    expect(m.rects[0].y).toBe(100);
    expect(m.rects[0].height).toBe(12);
  });

  it('returns [] when the query is longer than the page text', () => {
    expect(findTextMatches([item('hi')], 'hillside')).toEqual([]);
  });

  it('does literal (not fuzzy) matching, including accented characters', () => {
    expect(findTextMatches([item('café')], 'café')).toHaveLength(1);
    expect(findTextMatches([item('café')], 'cafe')).toHaveLength(0);
  });
});
