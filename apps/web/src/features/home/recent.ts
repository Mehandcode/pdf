// Pure recency helpers for the Recent Files hero (WS1 §3.1). Framework-free, unit-tested.
import type { ProjectSummaryDTO } from '@pdfsuite/shared';

/** Recency sort key in ms: last-opened if the project was ever opened, else last-updated. */
export function recencyKey(p: Pick<ProjectSummaryDTO, 'lastOpenedAt' | 'updatedAt'>): number {
  return Date.parse(p.lastOpenedAt ?? p.updatedAt);
}

/**
 * Returns a new array sorted most-recent first by `coalesce(lastOpenedAt, updatedAt)`,
 * tie-breaking on `updatedAt` desc then `id` asc so ordering is fully deterministic.
 */
export function sortByRecency(projects: readonly ProjectSummaryDTO[]): ProjectSummaryDTO[] {
  return [...projects].sort((a, b) => {
    const ka = recencyKey(a);
    const kb = recencyKey(b);
    if (ka !== kb) return kb - ka;
    const ua = Date.parse(a.updatedAt);
    const ub = Date.parse(b.updatedAt);
    if (ua !== ub) return ub - ua;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
