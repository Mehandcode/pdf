// Pure compare-setup helpers (02-export-compare.md §6.3 pairing, §8.6/§9.2 navigation stops).
import type { Hunk, PagePairing } from '@pdfsuite/pdf-engine';

/** Zip by position (§6.3): pairs[i] = { aPage: aPages[i] ?? null, bPage: bPages[i] ?? null }.
 * length = max(aPages.length, bPages.length); a null side means the pair is a whole-page
 * insertion/deletion. */
export function buildPagePairing(aPages: readonly number[], bPages: readonly number[]): PagePairing[] {
  const length = Math.max(aPages.length, bPages.length);
  const pairs: PagePairing[] = [];
  for (let i = 0; i < length; i++) {
    pairs.push({ pairIndex: i, aPage: aPages[i] ?? null, bPage: bPages[i] ?? null });
  }
  return pairs;
}

/**
 * Ordered "stops" for Next/Prev (§9.2): every non-equal hunk in document order, with a
 * delete+insert `changePartner` pair collapsed into ONE stop (keyed by whichever hunk id is
 * encountered first — the delete half, per §8.6's coalesce order).
 */
export function buildStops(hunks: readonly Hunk[]): number[] {
  const stops: number[] = [];
  const seen = new Set<number>();
  for (const h of hunks) {
    if (h.op === 'equal' || seen.has(h.id)) continue;
    stops.push(h.id);
    seen.add(h.id);
    if (h.changePartner !== null) seen.add(h.changePartner);
  }
  return stops;
}
