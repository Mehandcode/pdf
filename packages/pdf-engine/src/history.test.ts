import { describe, expect, it } from 'vitest';
import { NavigationHistory } from './history';

function entry(page: number, kind: 'jump' | 'adjacent' | 'link' | 'thumbnail' = 'jump') {
  return { kind, page, scrollFrac: 0, browserSync: kind !== 'adjacent' };
}

describe('NavigationHistory — push/back/forward basics', () => {
  it('push advances the pointer to the tip and assigns increasing seq', () => {
    const nav = new NavigationHistory<undefined>();
    const a = nav.push(entry(0));
    const b = nav.push(entry(1));
    expect(b.seq).toBeGreaterThan(a.seq);
    expect(nav.current()).toEqual(b);
    expect(nav.canBack()).toBe(true);
    expect(nav.canForward()).toBe(false);
  });

  it('back/forward move the pointer without mutating entries', () => {
    const nav = new NavigationHistory<undefined>();
    nav.push(entry(0));
    nav.push(entry(1));
    nav.push(entry(2));
    const snapshotBefore = nav.snapshot();
    expect(nav.back()?.page).toBe(1);
    expect(nav.back()?.page).toBe(0);
    expect(nav.canBack()).toBe(false);
    expect(nav.back()).toBeNull();
    expect(nav.forward()?.page).toBe(1);
    expect(nav.forward()?.page).toBe(2);
    expect(nav.forward()).toBeNull();
    // entries array contents never mutated by back/forward
    expect(nav.snapshot().entries).toEqual(snapshotBefore.entries);
  });
});

describe('NavigationHistory — branch-truncate contract (the pinned unit-tested contract)', () => {
  it('push after one or more backs destroys the old forward branch', () => {
    const nav = new NavigationHistory<undefined>();
    const a = nav.push(entry(0));
    nav.push(entry(1));
    nav.push(entry(2));
    nav.back();
    nav.back(); // now at A (page 0)
    const d = nav.push(entry(9)); // new branch
    const snap = nav.snapshot();
    expect(snap.entries.map((e) => e.page)).toEqual([0, 9]);
    expect(snap.index).toBe(1);
    expect(nav.canForward()).toBe(false);
    expect(snap.entries[0].seq).toBe(a.seq);
    expect(snap.entries[1].seq).toBe(d.seq);
  });
});

describe('NavigationHistory — coalesce (adjacent kind, same page)', () => {
  it('updates the current entry in place instead of pushing a new one', () => {
    const nav = new NavigationHistory<undefined>();
    nav.push(entry(5, 'jump'));
    const before = nav.snapshot();
    const updated = nav.push({ kind: 'adjacent', page: 5, scrollFrac: 0.5, browserSync: false });
    const after = nav.snapshot();
    expect(after.entries).toHaveLength(before.entries.length);
    expect(updated.scrollFrac).toBe(0.5);
    expect(after.entries[after.index].scrollFrac).toBe(0.5);
  });

  it('pushes normally when the adjacent entry targets a different page', () => {
    const nav = new NavigationHistory<undefined>();
    nav.push(entry(5, 'jump'));
    nav.push({ kind: 'adjacent', page: 6, scrollFrac: 0, browserSync: false });
    expect(nav.snapshot().entries.map((e) => e.page)).toEqual([5, 6]);
  });
});

describe('NavigationHistory — updateCurrent', () => {
  it('mutates the current entry only, without pushing', () => {
    const nav = new NavigationHistory<undefined>();
    nav.push(entry(0));
    nav.push(entry(1));
    nav.updateCurrent({ page: 1, scrollFrac: 0.25 });
    const snap = nav.snapshot();
    expect(snap.entries).toHaveLength(2);
    expect(snap.entries[1].scrollFrac).toBe(0.25);
  });
});

describe('NavigationHistory — goToSeq (popstate integration)', () => {
  it('moves the pointer to the entry with the given seq without mutating entries', () => {
    const nav = new NavigationHistory<undefined>();
    const a = nav.push(entry(0));
    nav.push(entry(1));
    const c = nav.push(entry(2));
    expect(nav.goToSeq(a.seq)?.page).toBe(0);
    expect(nav.current()?.page).toBe(0);
    expect(nav.goToSeq(c.seq)?.page).toBe(2);
  });

  it('returns null for an unknown seq (evicted or foreign)', () => {
    const nav = new NavigationHistory<undefined>();
    nav.push(entry(0));
    expect(nav.goToSeq(99999)).toBeNull();
  });
});

describe('NavigationHistory — meta payload (Stage 6 compare reuse)', () => {
  interface CompareMeta {
    pairIndex: number;
    hunkIndex: number;
  }

  it('carries an arbitrary meta payload through push/back/forward', () => {
    const nav = new NavigationHistory<CompareMeta>();
    nav.push({ kind: 'diff', page: 0, scrollFrac: 0, browserSync: false, meta: { pairIndex: 0, hunkIndex: 0 } });
    const entry2 = nav.push({
      kind: 'diff',
      page: 1,
      scrollFrac: 0,
      browserSync: false,
      meta: { pairIndex: 1, hunkIndex: 3 },
    });
    expect(entry2.meta).toEqual({ pairIndex: 1, hunkIndex: 3 });
    expect(nav.back()?.meta).toEqual({ pairIndex: 0, hunkIndex: 0 });
  });
});

describe('NavigationHistory — cap at 100 entries', () => {
  it('drops the oldest entries beyond the cap and keeps the pointer valid', () => {
    const nav = new NavigationHistory<undefined>();
    for (let i = 0; i < 150; i++) nav.push(entry(i));
    const snap = nav.snapshot();
    expect(snap.entries.length).toBe(100);
    expect(snap.entries[snap.entries.length - 1].page).toBe(149);
    expect(snap.index).toBe(99);
  });
});
