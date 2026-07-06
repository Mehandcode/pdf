import { describe, expect, it } from 'vitest';
import type { PositionedItem } from '@pdfsuite/pdf-engine';
import { searchAllPages, stepIndex, type PageText } from './findController';

function item(str: string, x = 0): PositionedItem {
  return { str, x, y: 100, w: 10 * str.length, h: 12 };
}

const pages: PageText[] = [
  { page: 0, items: [item('the quick brown')] },
  { page: 1, items: [item('fox the lazy')] },
  { page: 2, items: [item('nothing here')] },
];

describe('searchAllPages', () => {
  it('returns [] for an empty query', () => {
    expect(searchAllPages(pages, '')).toEqual([]);
  });

  it('collects matches across pages in page order, tagged with the page', () => {
    const hits = searchAllPages(pages, 'the');
    expect(hits.map((h) => h.page)).toEqual([0, 1]);
  });

  it('reports no hits when nothing matches', () => {
    expect(searchAllPages(pages, 'zzz')).toEqual([]);
  });
});

describe('stepIndex', () => {
  it('returns -1 when there are no matches', () => {
    expect(stepIndex(-1, 0, 1)).toBe(-1);
  });

  it('snaps to the first/last from an unset index', () => {
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
  });

  it('wraps forward and backward', () => {
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(1, 3, 1)).toBe(2);
  });
});
