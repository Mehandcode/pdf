// pageRange.ts — page-range parser (02-export-compare.md §6.2, Amendment A3).
// Additive file: not in foundation §3's original pdf-engine listing, but named by both this
// spec's grammar and the Stage 6 "range parser" test; kept separate from textDiff.ts so the
// export dialog's custom-range field doesn't need to import the (much heavier) diff engine for a
// string utility.
//
// Grammar (whitespace tolerant, 1-based, inclusive):
//   ranges := WS? range (WS? ',' WS? range)* WS?
//   range  := int (WS? '-' WS? int)?
//   int    := [0-9]+   (no sign, no leading '+')

export type RangeParseError =
  | { code: 'SYNTAX'; position: number } // unexpected char / empty segment
  | { code: 'OUT_OF_BOUNDS'; page: number; max: number }
  | { code: 'REVERSED'; from: number; to: number } // "5-2"
  | { code: 'EMPTY' };

export type ParsePageRangesResult = { ok: true; pages: number[] } | { ok: false; error: RangeParseError };

/**
 * Parses a 1-based, comma/dash page-range string against `pageCount`.
 * `pages`: 0-based indices, expanded in written order, duplicates dropped keeping first
 * occurrence ("3,1-4" -> [2,0,1,3]). "1-5,8" with pageCount >= 8 -> [0,1,2,3,4,7].
 */
export function parsePageRanges(input: string, pageCount: number): ParsePageRangesResult {
  if (input.trim().length === 0) return { ok: false, error: { code: 'EMPTY' } };

  const n = input.length;
  let i = 0;

  const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';
  const isWs = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  const skipWs = (): void => {
    while (i < n && isWs(input[i])) i++;
  };
  const parseInt_ = (): number | null => {
    const start = i;
    while (i < n && isDigit(input[i])) i++;
    if (i === start) return null;
    return Number(input.slice(start, i));
  };

  const ranges: { from: number; to: number }[] = [];

  skipWs();
  if (i >= n) return { ok: false, error: { code: 'EMPTY' } };

  for (;;) {
    skipWs();
    const numStart = i;
    const from = parseInt_();
    if (from === null) return { ok: false, error: { code: 'SYNTAX', position: numStart } };

    skipWs();
    let to = from;
    if (input[i] === '-') {
      i++;
      skipWs();
      const toStart = i;
      const toVal = parseInt_();
      if (toVal === null) return { ok: false, error: { code: 'SYNTAX', position: toStart } };
      to = toVal;
      skipWs();
    }

    if (from > to) return { ok: false, error: { code: 'REVERSED', from, to } };
    if (from < 1 || to > pageCount) {
      const badPage = from < 1 ? from : to;
      return { ok: false, error: { code: 'OUT_OF_BOUNDS', page: badPage, max: pageCount } };
    }

    ranges.push({ from, to });

    if (i >= n) break;
    if (input[i] === ',') {
      i++;
      continue;
    }
    return { ok: false, error: { code: 'SYNTAX', position: i } };
  }

  const pages: number[] = [];
  const seen = new Set<number>();
  for (const r of ranges) {
    for (let p = r.from; p <= r.to; p++) {
      const idx = p - 1;
      if (!seen.has(idx)) {
        seen.add(idx);
        pages.push(idx);
      }
    }
  }
  return { ok: true, pages };
}
