// Pure helpers for the annotation sidebar (01-frontend-pdf-engine.md §10): date-filter
// predicates, sidebar sort order, snippets and relative timestamps. Framework-free and
// unit-tested (sidebarFilters.test.ts).
import type { Annotation } from '@pdfsuite/shared';

export type DateFilter =
  | { kind: 'all' }
  | { kind: 'today' }
  | { kind: 'last7' }
  | { kind: 'last30' }
  | { kind: 'custom'; from?: string; to?: string }; // yyyy-mm-dd (local dates, inclusive)

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whether `timestampIso` passes the date filter, evaluated relative to `now`. */
export function dateFilterMatches(filter: DateFilter, timestampIso: string, now: Date = new Date()): boolean {
  if (filter.kind === 'all') return true;
  const t = Date.parse(timestampIso);
  if (Number.isNaN(t)) return false;
  if (filter.kind === 'today') return t >= startOfLocalDay(now);
  if (filter.kind === 'last7') return t >= now.getTime() - 7 * DAY_MS;
  if (filter.kind === 'last30') return t >= now.getTime() - 30 * DAY_MS;
  // custom: local-date inclusive range; open ends allowed
  if (filter.from) {
    const from = Date.parse(`${filter.from}T00:00:00`);
    if (!Number.isNaN(from) && t < from) return false;
  }
  if (filter.to) {
    const to = Date.parse(`${filter.to}T00:00:00`);
    if (!Number.isNaN(to) && t >= to + DAY_MS) return false;
  }
  return true;
}

/** Sidebar order: `(page, timestamp)` ascending (§10). Stable for equal keys. */
export function sortForSidebar(annotations: readonly Annotation[]): Annotation[] {
  return [...annotations].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    const ta = Date.parse(a.timestamp);
    const tb = Date.parse(b.timestamp);
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

const TOOL_LABELS: Record<Annotation['tool'], string> = {
  pen: 'Pen',
  highlighter: 'Highlighter',
  'text-highlight': 'Text highlight',
  'text-underline': 'Underline',
  'text-strikeout': 'Strikeout',
  rect: 'Rectangle',
  comment: 'Comment',
  link: 'Link',
  signature: 'Signature',
  line: 'Line',
};

export function toolLabel(tool: Annotation['tool']): string {
  return TOOL_LABELS[tool];
}

/** Row snippet: `content` first 80 chars for comment/link; tool name otherwise (§10). */
export function snippetFor(a: Annotation): string {
  if ((a.tool === 'comment' || a.tool === 'link') && a.content) {
    return a.content.length > 80 ? `${a.content.slice(0, 80)}…` : a.content;
  }
  return TOOL_LABELS[a.tool];
}

/** Compact relative time ("just now", "5m ago", "3h ago", "2d ago", else local date). */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = now.getTime() - t;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < DAY_MS) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 30 * DAY_MS) return `${Math.floor(diff / DAY_MS)}d ago`;
  return new Date(t).toLocaleDateString();
}

/** Distinct authors, in first-appearance order (author filter dropdown). */
export function distinctAuthors(annotations: readonly Annotation[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of annotations) {
    if (!seen.has(a.author)) {
      seen.add(a.author);
      out.push(a.author);
    }
  }
  return out;
}
