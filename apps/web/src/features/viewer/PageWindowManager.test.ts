import { describe, expect, it, vi } from 'vitest';
import {
  binarySearchRange,
  buildOffsets,
  computeScrollCompensation,
  LruTracker,
  PageWindowManager,
  totalHeight,
} from './PageWindowManager';

describe('buildOffsets / totalHeight', () => {
  it('computes prefix-sum offsets with the gap between pages', () => {
    const heights = [100, 200, 50];
    const offsets = buildOffsets(heights, 10);
    expect(offsets).toEqual([0, 110, 320]);
    expect(totalHeight(heights, 10)).toBe(320 + 50);
  });

  it('handles an empty layout', () => {
    expect(buildOffsets([], 10)).toEqual([]);
    expect(totalHeight([], 10)).toBe(0);
  });
});

describe('binarySearchRange', () => {
  const heights = [100, 200, 50, 300, 80];
  const offsets = buildOffsets(heights, 10); // [0, 110, 320, 380, 690]

  it('finds the exact intersecting range for a viewport in the middle', () => {
    // viewport [150, 400) intersects page1 [110,310), page2[320,370), page3[380,690)? 690 excluded start<400 true
    expect(binarySearchRange(offsets, heights, 150, 400)).toEqual([1, 3]);
  });

  it('finds a single page for a narrow viewport fully inside one page', () => {
    expect(binarySearchRange(offsets, heights, 0, 50)).toEqual([0, 0]);
  });

  it('returns an empty range when scrolled past the end', () => {
    const [first, last] = binarySearchRange(offsets, heights, 10_000, 10_100);
    expect(first).toBeGreaterThan(last);
  });

  it('returns an empty range for an empty layout', () => {
    expect(binarySearchRange([], [], 0, 100)).toEqual([0, -1]);
  });

  it('covers the first page when viewport starts before content', () => {
    expect(binarySearchRange(offsets, heights, -50, 50)).toEqual([0, 0]);
  });
});

describe('computeScrollCompensation', () => {
  it('sums height deltas only for pages above the first visible index', () => {
    const oldHeights = [100, 100, 100, 100];
    const newHeights = [100, 150, 300, 100]; // index 1 and 2 changed
    // firstVisibleIndex = 2: only index 1 is "above" -> delta = +50
    expect(computeScrollCompensation([1, 2], oldHeights, newHeights, 2)).toBe(50);
  });

  it('ignores changes at or below the first visible index', () => {
    const oldHeights = [100, 100, 100];
    const newHeights = [100, 100, 400];
    expect(computeScrollCompensation([2], oldHeights, newHeights, 2)).toBe(0);
  });

  it('returns 0 when nothing changed', () => {
    expect(computeScrollCompensation([], [100], [100], 0)).toBe(0);
  });
});

describe('LruTracker', () => {
  it('touches move an entry to the most-recently-used end', () => {
    const lru = new LruTracker();
    lru.touch(1);
    lru.touch(2);
    lru.touch(3);
    lru.touch(1); // re-touch 1: now order is [2,3,1]
    expect(lru.oldestExcluding(new Set())).toBe(2);
  });

  it('oldestExcluding skips protected/intersecting indices', () => {
    const lru = new LruTracker();
    lru.touch(1);
    lru.touch(2);
    lru.touch(3);
    expect(lru.oldestExcluding(new Set([1, 2]))).toBe(3);
  });

  it('delete removes an entry', () => {
    const lru = new LruTracker();
    lru.touch(1);
    lru.touch(2);
    lru.delete(1);
    expect(lru.has(1)).toBe(false);
    expect(lru.size).toBe(1);
  });
});

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PageWindowManager render queue', () => {
  it('renders at most MAX_CONCURRENT_RENDERS pages at once, draining the queue as they resolve', async () => {
    const pending = new Map<number, ReturnType<typeof deferred<void>>>();
    const renderPage = vi.fn((i: number) => {
      const d = deferred<void>();
      pending.set(i, d);
      return d.promise;
    });
    const releasePage = vi.fn();
    const heights = [100, 100, 100, 100, 100];
    const mgr = new PageWindowManager(heights, { renderPage, releasePage }, { maxConcurrent: 2, maxLive: 8 });

    mgr.onScrollFrame(0, 500); // mounts everything (small doc)
    for (let i = 0; i < 5; i++) mgr.onIntersect(i, true);

    expect(renderPage).toHaveBeenCalledTimes(2);
    expect(mgr.stateOf(0)).toBe('rendering');
    expect(mgr.stateOf(1)).toBe('rendering');
    expect(mgr.stateOf(2)).toBe('queued');

    pending.get(0)!.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mgr.stateOf(0)).toBe('rendered');
    expect(renderPage).toHaveBeenCalledTimes(3);
  });

  it('evicts the oldest non-intersecting live page once MAX_LIVE is reached', async () => {
    const releasePage = vi.fn();
    const renderPage = vi.fn(() => Promise.resolve());
    const heights = new Array(10).fill(100);
    const mgr = new PageWindowManager(heights, { renderPage, releasePage }, { maxConcurrent: 1, maxLive: 2 });

    mgr.onScrollFrame(0, 1000);
    mgr.onIntersect(0, true);
    await Promise.resolve();
    await Promise.resolve();
    mgr.onIntersect(0, false); // scrolled away but still "live" (rendered, not released)

    mgr.onIntersect(1, true);
    await Promise.resolve();
    await Promise.resolve();
    mgr.onIntersect(1, false);

    // A third page pushes the live count (0,1) over maxLive=2 -> page 0 (oldest, not intersecting) evicted
    mgr.onIntersect(2, true);
    await Promise.resolve();
    await Promise.resolve();

    expect(releasePage).toHaveBeenCalledWith(0);
  });

  it('never evicts a currently-intersecting page', async () => {
    const releasePage = vi.fn();
    const renderPage = vi.fn(() => Promise.resolve());
    const heights = new Array(10).fill(100);
    const mgr = new PageWindowManager(heights, { renderPage, releasePage }, { maxConcurrent: 1, maxLive: 2 });

    mgr.onScrollFrame(0, 1000);
    mgr.onIntersect(0, true); // stays intersecting (e.g. huge viewport)
    await Promise.resolve();
    await Promise.resolve();
    mgr.onIntersect(1, true);
    await Promise.resolve();
    await Promise.resolve();
    mgr.onIntersect(2, true);
    await Promise.resolve();
    await Promise.resolve();

    expect(releasePage).not.toHaveBeenCalledWith(0);
  });

  it('dominantVisible picks the page with the largest overlap', () => {
    const heights = [100, 100, 100];
    const mgr = new PageWindowManager(heights, { renderPage: () => Promise.resolve(), releasePage: () => {} });
    // offsets (gap=12): [0, 112, 224]; viewport [90, 200) overlaps page0 by 22 (90..112), page1 by 88 (112..200)
    expect(mgr.dominantVisible(90, 110)).toBe(1);
  });

  it('setHeights marks changed rendered pages stale and returns the scroll-compensation delta', async () => {
    const renderPage = vi.fn(() => Promise.resolve());
    const releasePage = vi.fn();
    const heights = [100, 100, 100];
    const mgr = new PageWindowManager(heights, { renderPage, releasePage }, { maxConcurrent: 3 });
    mgr.onScrollFrame(0, 400);
    mgr.onIntersect(0, true);
    mgr.onIntersect(1, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.stateOf(0)).toBe('rendered');
    expect(mgr.stateOf(1)).toBe('rendered');

    const delta = mgr.setHeights([100, 250, 100], 1);
    expect(delta).toBe(0); // index 1 changed but is not ABOVE firstVisibleIndex=1
    expect(mgr.stateOf(1)).toBe('stale');
  });
});
