import { describe, expect, it } from 'vitest';
import type { Annotation } from '@pdfsuite/shared';
import {
  dateFilterMatches,
  distinctAuthors,
  relativeTime,
  snippetFor,
  sortForSidebar,
} from './sidebarFilters';

const NOW = new Date('2026-07-04T12:00:00.000Z');

function annot(overrides: Partial<Annotation>): Annotation {
  return {
    id: crypto.randomUUID(),
    page: 0,
    author: 'Alice',
    timestamp: '2026-07-04T10:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    color: '#1a1a1e',
    thickness: 2,
    opacity: 1,
    content: null,
    ...overrides,
  };
}

describe('dateFilterMatches', () => {
  it('all matches everything', () => {
    expect(dateFilterMatches({ kind: 'all' }, '1999-01-01T00:00:00.000Z', NOW)).toBe(true);
  });

  it('today matches only timestamps from the local day', () => {
    const startToday = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 1).toISOString();
    expect(dateFilterMatches({ kind: 'today' }, startToday, NOW)).toBe(true);
    expect(dateFilterMatches({ kind: 'today' }, '2026-07-01T10:00:00.000Z', NOW)).toBe(false);
  });

  it('last7 / last30 use rolling windows', () => {
    expect(dateFilterMatches({ kind: 'last7' }, '2026-06-30T12:00:00.000Z', NOW)).toBe(true);
    expect(dateFilterMatches({ kind: 'last7' }, '2026-06-20T12:00:00.000Z', NOW)).toBe(false);
    expect(dateFilterMatches({ kind: 'last30' }, '2026-06-20T12:00:00.000Z', NOW)).toBe(true);
    expect(dateFilterMatches({ kind: 'last30' }, '2026-05-01T12:00:00.000Z', NOW)).toBe(false);
  });

  it('custom range is local-date inclusive on both ends', () => {
    const f = { kind: 'custom' as const, from: '2026-07-01', to: '2026-07-02' };
    expect(dateFilterMatches(f, new Date(2026, 6, 1, 0, 0, 1).toISOString(), NOW)).toBe(true);
    expect(dateFilterMatches(f, new Date(2026, 6, 2, 23, 59).toISOString(), NOW)).toBe(true);
    expect(dateFilterMatches(f, new Date(2026, 6, 3, 0, 1).toISOString(), NOW)).toBe(false);
    expect(dateFilterMatches(f, new Date(2026, 5, 30, 23, 59).toISOString(), NOW)).toBe(false);
  });

  it('custom with open ends', () => {
    expect(dateFilterMatches({ kind: 'custom', from: '2026-07-01' }, '2026-07-10T00:00:00.000Z', NOW)).toBe(true);
    expect(dateFilterMatches({ kind: 'custom', to: '2026-06-01' }, '2026-07-01T00:00:00.000Z', NOW)).toBe(false);
  });

  it('invalid timestamps never match filtered presets', () => {
    expect(dateFilterMatches({ kind: 'last7' }, 'garbage', NOW)).toBe(false);
  });
});

describe('sortForSidebar', () => {
  it('sorts by (page, timestamp) ascending', () => {
    const a = annot({ page: 2, timestamp: '2026-07-01T00:00:00.000Z' });
    const b = annot({ page: 0, timestamp: '2026-07-03T00:00:00.000Z' });
    const c = annot({ page: 0, timestamp: '2026-07-02T00:00:00.000Z' });
    expect(sortForSidebar([a, b, c]).map((x) => x.id)).toEqual([c.id, b.id, a.id]);
  });

  it('does not mutate the input', () => {
    const input = [annot({ page: 1 }), annot({ page: 0 })];
    const copy = [...input];
    sortForSidebar(input);
    expect(input).toEqual(copy);
  });
});

describe('snippetFor', () => {
  it('uses content for comments/links, truncated to 80 chars', () => {
    const long = 'x'.repeat(100);
    expect(snippetFor(annot({ tool: 'comment', content: long }))).toBe(`${'x'.repeat(80)}…`);
    expect(snippetFor(annot({ tool: 'link', content: 'https://example.com' }))).toBe('https://example.com');
  });

  it('uses the tool name otherwise', () => {
    expect(snippetFor(annot({ tool: 'pen' }))).toBe('Pen');
    expect(snippetFor(annot({ tool: 'text-strikeout' }))).toBe('Strikeout');
  });
});

describe('relativeTime', () => {
  it('buckets by age', () => {
    expect(relativeTime('2026-07-04T11:59:40.000Z', NOW)).toBe('just now');
    expect(relativeTime('2026-07-04T11:55:00.000Z', NOW)).toBe('5m ago');
    expect(relativeTime('2026-07-04T09:00:00.000Z', NOW)).toBe('3h ago');
    expect(relativeTime('2026-07-02T12:00:00.000Z', NOW)).toBe('2d ago');
  });
});

describe('distinctAuthors', () => {
  it('returns unique authors in first-appearance order', () => {
    const list = [annot({ author: 'B' }), annot({ author: 'A' }), annot({ author: 'B' })];
    expect(distinctAuthors(list)).toEqual(['B', 'A']);
  });
});
