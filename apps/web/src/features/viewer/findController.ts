// Pure orchestration for in-app Find (WS1 S6). Runs the engine's per-page literal search across
// all pages and steps the active match. Framework-free + unit-tested (findController.test.ts); the
// FindBar UI and EditorPage wiring just call these.
import { findTextMatches, type PositionedItem, type TextMatch } from '@pdfsuite/pdf-engine';

export interface PageText {
  /** Index into project pages[]. */
  page: number;
  items: PositionedItem[];
}

export interface FindHit extends TextMatch {
  page: number;
}

/** All matches across all pages, in page order. `[]` for an empty query. */
export function searchAllPages(pages: readonly PageText[], query: string): FindHit[] {
  if (query.length === 0) return [];
  const hits: FindHit[] = [];
  for (const p of pages) {
    for (const m of findTextMatches(p.items, query)) hits.push({ ...m, page: p.page });
  }
  return hits;
}

/** Wrapping step. Returns -1 when there are no matches; snaps to an end when starting from -1. */
export function stepIndex(current: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0) return dir > 0 ? 0 : total - 1;
  return (current + dir + total) % total;
}
