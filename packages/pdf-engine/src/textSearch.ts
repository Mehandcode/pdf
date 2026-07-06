// textSearch.ts (WS1 §4.4) — pure, framework-free literal text search over one page's positioned
// text items. Consumes `PositionedItem[]` (from textExtraction.ts) so it is Node-unit-testable
// with plain fixtures. Match rectangles are in PDF points, y-up (baseline), ready for coords.ts to
// convert at the drawing surface. Sub-item x extents are approximated by proportional width
// slicing (per-glyph metrics aren't available) — the overlay is a soft focus ring, not a legal
// artifact, so this approximation is acceptable and documented.
import type { PositionedItem } from './textExtraction';

export interface TextMatch {
  /** One rect per PositionedItem the match spans (PDF points, y-up). */
  rects: { x: number; y: number; width: number; height: number }[];
  /** Index of the first spanned item + char offset within it — stable active-match identity. */
  itemIndex: number;
  charOffset: number;
}

interface CharPos {
  item: number; // -1 for a synthetic joiner space between items
  off: number;
}

function buildRects(items: readonly PositionedItem[], span: CharPos[]): TextMatch['rects'] {
  const rects: TextMatch['rects'] = [];
  let group: { item: number; start: number; end: number } | null = null;
  const flush = (): void => {
    if (!group) return;
    const it = items[group.item];
    const len = it.str.length || 1;
    const x0 = it.x + (group.start / len) * it.w;
    const x1 = it.x + ((group.end + 1) / len) * it.w;
    rects.push({ x: x0, y: it.y, width: Math.max(0, x1 - x0), height: it.h });
    group = null;
  };
  for (const c of span) {
    if (c.item < 0) {
      flush();
      continue;
    }
    if (group && group.item === c.item) group.end = c.off;
    else {
      flush();
      group = { item: c.item, start: c.off, end: c.off };
    }
  }
  flush();
  return rects;
}

/**
 * Case-insensitive literal substring search over one page's positioned items. Items are joined
 * with single spaces (matching visual word gaps); matches may span item boundaries. Matches are
 * non-overlapping. Returns `[]` for an empty query or a page with no matches.
 */
export function findTextMatches(items: readonly PositionedItem[], query: string): TextMatch[] {
  if (query.length === 0) return [];

  const map: CharPos[] = [];
  let joined = '';
  items.forEach((it, i) => {
    if (i > 0) {
      joined += ' ';
      map.push({ item: -1, off: 0 });
    }
    for (let o = 0; o < it.str.length; o++) {
      joined += it.str[o];
      map.push({ item: i, off: o });
    }
  });

  const hay = joined.toLowerCase();
  const needle = query.toLowerCase();
  const matches: TextMatch[] = [];
  let from = 0;
  for (;;) {
    const idx = hay.indexOf(needle, from);
    if (idx < 0) break;
    const span = map.slice(idx, idx + needle.length);
    const firstReal = span.find((c) => c.item >= 0);
    matches.push({
      rects: buildRects(items, span),
      itemIndex: firstReal ? firstReal.item : -1,
      charOffset: firstReal ? firstReal.off : 0,
    });
    from = idx + needle.length;
  }
  return matches;
}
