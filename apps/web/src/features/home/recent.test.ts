import { describe, expect, it } from 'vitest';
import type { ProjectSummaryDTO } from '@pdfsuite/shared';
import { recencyKey, sortByRecency } from './recent';

function summary(over: Partial<ProjectSummaryDTO> & { id: string }): ProjectSummaryDTO {
  return {
    id: over.id,
    name: over.name ?? over.id,
    pageCount: over.pageCount ?? 1,
    annotationCount: over.annotationCount ?? 0,
    createdAt: over.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: over.updatedAt ?? '2026-01-01T00:00:00.000Z',
    lastOpenedAt: 'lastOpenedAt' in over ? over.lastOpenedAt! : null,
  };
}

describe('recencyKey', () => {
  it('uses lastOpenedAt when present', () => {
    expect(recencyKey({ lastOpenedAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })).toBe(
      Date.parse('2026-05-01T00:00:00.000Z'),
    );
  });

  it('falls back to updatedAt when never opened', () => {
    expect(recencyKey({ lastOpenedAt: null, updatedAt: '2026-03-01T00:00:00.000Z' })).toBe(
      Date.parse('2026-03-01T00:00:00.000Z'),
    );
  });
});

describe('sortByRecency', () => {
  it('orders by lastOpenedAt desc ahead of updatedAt', () => {
    const a = summary({ id: 'a', updatedAt: '2026-06-01T00:00:00.000Z', lastOpenedAt: null }); // key = Jun 1
    const b = summary({ id: 'b', updatedAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-07-01T00:00:00.000Z' }); // key = Jul 1
    expect(sortByRecency([a, b]).map((p) => p.id)).toEqual(['b', 'a']);
  });

  it('a never-opened recent update beats an old open', () => {
    const fresh = summary({ id: 'fresh', updatedAt: '2026-07-05T00:00:00.000Z', lastOpenedAt: null });
    const stale = summary({ id: 'stale', updatedAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-02-01T00:00:00.000Z' });
    expect(sortByRecency([stale, fresh]).map((p) => p.id)).toEqual(['fresh', 'stale']);
  });

  it('is deterministic on ties (updatedAt then id)', () => {
    const same = '2026-04-01T00:00:00.000Z';
    const x = summary({ id: 'x', updatedAt: same, lastOpenedAt: same });
    const y = summary({ id: 'y', updatedAt: same, lastOpenedAt: same });
    expect(sortByRecency([y, x]).map((p) => p.id)).toEqual(['x', 'y']);
  });

  it('does not mutate its input', () => {
    const input = [summary({ id: 'b' }), summary({ id: 'a' })];
    const before = input.map((p) => p.id);
    sortByRecency(input);
    expect(input.map((p) => p.id)).toEqual(before);
  });
});
