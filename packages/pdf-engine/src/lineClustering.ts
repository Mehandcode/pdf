// lineClustering.ts — shared line-clustering primitive for pdf.js `PositionedItem`-shaped text.
// Extracted from `exportDocx.ts#reconstructPage` (review round 2, Important finding 2) because the
// same baseline-clustering + gap-based word-joining heuristic was verbatim-duplicated in
// `apps/web/src/features/text/useOcr.ts`'s born-digital fast path. Pure, framework-agnostic —
// consumed by both `exportDocx.ts` (DOCX paragraph reconstruction) and `useOcr.ts` (born-digital
// text-object construction).
interface PositionedItemLike {
  x: number; // PDF points, left edge
  y: number; // PDF points, y-up baseline
  w: number; // item width, PDF points
  h: number; // item height, PDF points
}

export interface TextLine<T extends PositionedItemLike> {
  /** Running mean baseline y of the line's items — used both while clustering (to decide whether
   * the NEXT item belongs to this line) and by callers doing gap-based paragraph heuristics. */
  y: number;
  /** This line's items, sorted left-to-right (x ascending). */
  items: T[];
}

function mean(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Cluster page text items into lines by baseline proximity, in top-to-bottom / left-to-right
 * reading order. An item joins the current line when
 * `|item.y - line.y| <= Math.max(2, 0.4 * item.h)` (the running line baseline vs. the item's own
 * baseline, tolerant of small height-relative jitter, floored at 2pt for very small text) —
 * otherwise it starts a new line. Pure; does not mutate the input.
 */
export function clusterTextLines<T extends PositionedItemLike>(items: readonly T[]): TextLine<T>[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: TextLine<T>[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.y - last.y) <= Math.max(2, 0.4 * it.h)) {
      last.items.push(it);
      last.y = mean(last.items.map((tok) => tok.y));
    } else {
      lines.push({ y: it.y, items: [it] });
    }
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

/**
 * Join one line's left-to-right-sorted items into text, inserting a single space wherever the
 * horizontal gap between consecutive items exceeds `0.25 * the following item's height` (word
 * boundary heuristic — smaller gaps are treated as intra-word kerning). Does not otherwise
 * normalize whitespace; callers that need whitespace-collapsed output should do that themselves.
 */
export function joinLineText<T extends PositionedItemLike & { str: string }>(items: readonly T[]): string {
  if (items.length === 0) return '';
  let text = items[0].str;
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    const gap = cur.x - (prev.x + prev.w);
    text += (gap > 0.25 * cur.h ? ' ' : '') + cur.str;
  }
  return text;
}
