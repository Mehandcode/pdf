// PageWindowManager — pure layout/windowing/render-queue logic for the virtualized continuous
// scroll (01-frontend-pdf-engine.md §2). Framework-free so the math is Node-unit-testable; the
// React shell (`VirtualizedPageList.tsx`) owns the DOM/IntersectionObserver/pdf.js wiring and
// injects `renderPage`/`releasePage` callbacks here.
export const GAP = 12;
export const OVERSCAN_PAGES = 1;
export const MAX_LIVE_CANVASES = 8;
export const MAX_CONCURRENT_RENDERS = 2;

/** Prefix-sum offsets (§2.1): offset[i] = sum(heights[<i]) + GAP*i. */
export function buildOffsets(heights: readonly number[], gap = GAP): number[] {
  const offsets: number[] = new Array(heights.length);
  let acc = 0;
  for (let i = 0; i < heights.length; i++) {
    offsets[i] = acc;
    acc += heights[i] + gap;
  }
  return offsets;
}

export function totalHeight(heights: readonly number[], gap = GAP): number {
  if (heights.length === 0) return 0;
  const offsets = buildOffsets(heights, gap);
  return offsets[offsets.length - 1] + heights[heights.length - 1];
}

/**
 * Binary search over prefix-sum offsets: returns the inclusive index range whose page box
 * intersects the open interval `[top, bottom)`. Empty layout -> `[0, -1]` (empty range).
 */
export function binarySearchRange(
  offsets: readonly number[],
  heights: readonly number[],
  top: number,
  bottom: number,
): [number, number] {
  const n = offsets.length;
  if (n === 0) return [0, -1];

  // First index whose box end (offset+height) is past `top`.
  let lo = 0;
  let hi = n - 1;
  let first = n; // sentinel: "none found" (all boxes end at/before top)
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] + heights[mid] > top) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  if (first === n) return [n - 1, n - 2]; // scrolled past the end: empty range

  // Last index whose box start (offset) is before `bottom`.
  lo = 0;
  hi = n - 1;
  let last = -1; // sentinel: "none found" (all boxes start at/after bottom)
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] < bottom) {
      last = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (last === -1) return [0, -1]; // viewport before the start: empty range

  if (first > last) return [first, first - 1];
  return [first, last];
}

/**
 * Scroll anchoring (§2.1): after a batch of page sizes resolves (heights change for `changed`
 * indices), sum the height deltas strictly above `firstVisibleIndex` — add this to `scrollTop` so
 * content already scrolled past does not jump.
 */
export function computeScrollCompensation(
  changed: readonly number[],
  oldHeights: readonly number[],
  newHeights: readonly number[],
  firstVisibleIndex: number,
): number {
  let delta = 0;
  for (const i of changed) {
    if (i < firstVisibleIndex) delta += newHeights[i] - oldHeights[i];
  }
  return delta;
}

/** Least-recently-touched-first tracker (§2.3 `liveLru`). */
export class LruTracker {
  private order: number[] = [];

  touch(i: number): void {
    const idx = this.order.indexOf(i);
    if (idx !== -1) this.order.splice(idx, 1);
    this.order.push(i);
  }

  delete(i: number): void {
    const idx = this.order.indexOf(i);
    if (idx !== -1) this.order.splice(idx, 1);
  }

  has(i: number): boolean {
    return this.order.includes(i);
  }

  get size(): number {
    return this.order.length;
  }

  /** Oldest-touched entry not in `exclude` (protects currently-intersecting pages, §2.3). */
  oldestExcluding(exclude: ReadonlySet<number>): number | undefined {
    for (const i of this.order) {
      if (!exclude.has(i)) return i;
    }
    return undefined;
  }

  values(): number[] {
    return [...this.order];
  }
}

export type PageRenderState = 'blank' | 'queued' | 'rendering' | 'rendered' | 'stale';

export interface PageWindowManagerCallbacks {
  /** Must resolve once the page's canvases are painted; reject/throw on cancellation. */
  renderPage(index: number): Promise<void>;
  /** Free backing store (canvas width=height=0 etc.) for a page leaving the live set. */
  releasePage(index: number): void;
  onStateChange?(index: number, state: PageRenderState): void;
}

export interface PageWindowManagerOptions {
  gap?: number;
  overscanPages?: number;
  maxLive?: number;
  maxConcurrent?: number;
}

/** Owns layout + the mount/render/release state machine (§2.2–§2.4). Environment-agnostic:
 * `renderPage`/`releasePage` are injected, so pump/eviction/concurrency-cap logic is directly
 * unit-testable with fakes even though real rendering only happens in the browser. */
export class PageWindowManager {
  private heights: number[];
  private offsets: number[];
  private readonly gap: number;
  private readonly overscanPages: number;
  private readonly maxLive: number;
  private readonly maxConcurrent: number;

  private state = new Map<number, PageRenderState>();
  private lru = new LruTracker();
  private intersecting = new Set<number>();
  private mountRangeValue: [number, number] = [0, -1];
  private queued: number[] = [];
  private inFlight = new Set<number>();

  constructor(
    heights: readonly number[],
    private readonly cb: PageWindowManagerCallbacks,
    opts: PageWindowManagerOptions = {},
  ) {
    this.heights = [...heights];
    this.gap = opts.gap ?? GAP;
    this.overscanPages = opts.overscanPages ?? OVERSCAN_PAGES;
    this.maxLive = opts.maxLive ?? MAX_LIVE_CANVASES;
    this.maxConcurrent = opts.maxConcurrent ?? MAX_CONCURRENT_RENDERS;
    this.offsets = buildOffsets(this.heights, this.gap);
  }

  get mountRange(): [number, number] {
    return this.mountRangeValue;
  }

  get pageCount(): number {
    return this.heights.length;
  }

  get totalHeight(): number {
    return totalHeight(this.heights, this.gap);
  }

  offsetOf(i: number): number {
    return this.offsets[i] ?? 0;
  }

  heightOf(i: number): number {
    return this.heights[i] ?? 0;
  }

  stateOf(i: number): PageRenderState {
    return this.state.get(i) ?? 'blank';
  }

  /** Rebuild layout with new heights (real sizes resolved, or zoom change). Returns the
   * scroll-compensation delta (§2.1) to add to `scrollTop`, using the CURRENT (pre-rebuild)
   * `firstVisibleIndex`. Rendered pages whose height changed are marked `stale` for re-render. */
  setHeights(newHeights: readonly number[], firstVisibleIndex: number): number {
    const oldHeights = this.heights;
    const changed: number[] = [];
    for (let i = 0; i < newHeights.length; i++) {
      if (oldHeights[i] !== newHeights[i]) changed.push(i);
    }
    const delta = computeScrollCompensation(changed, oldHeights, newHeights, firstVisibleIndex);
    this.heights = [...newHeights];
    this.offsets = buildOffsets(this.heights, this.gap);
    for (const i of changed) {
      if (this.state.get(i) === 'rendered') this.markStale(i);
    }
    return delta;
  }

  /** Mark ALL rendered pages stale (zoom/dpr change, §2.4 `onZoomChanged`). */
  markAllRenderedStale(): void {
    for (const [i, s] of this.state) {
      if (s === 'rendered') this.markStale(i);
    }
  }

  onScrollFrame(scrollTop: number, viewportHeight: number): [number, number] {
    const [first, last] = binarySearchRange(this.offsets, this.heights, scrollTop, scrollTop + viewportHeight);
    if (first > last) {
      this.mountRangeValue = [0, -1];
      return this.mountRangeValue;
    }
    const mountFirst = Math.max(0, first - this.overscanPages);
    const mountLast = Math.min(this.heights.length - 1, last + this.overscanPages);
    this.mountRangeValue = [mountFirst, mountLast];
    return this.mountRangeValue;
  }

  /** Page with the largest visible overlap in `[scrollTop, scrollTop+viewportHeight]` (§2.2). */
  dominantVisible(scrollTop: number, viewportHeight: number): number {
    const [first, last] = binarySearchRange(this.offsets, this.heights, scrollTop, scrollTop + viewportHeight);
    if (first > last) return Math.max(0, Math.min(first, this.heights.length - 1));
    let best = first;
    let bestOverlap = -1;
    for (let i = first; i <= last; i++) {
      const top = Math.max(scrollTop, this.offsets[i]);
      const bottom = Math.min(scrollTop + viewportHeight, this.offsets[i] + this.heights[i]);
      const overlap = Math.max(0, bottom - top);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = i;
      }
    }
    return best;
  }

  onIntersect(index: number, isIntersecting: boolean): void {
    if (isIntersecting) {
      this.intersecting.add(index);
      this.lru.touch(index);
      const st = this.stateOf(index);
      if (st === 'blank' || st === 'stale') this.enqueue(index);
    } else {
      this.intersecting.delete(index);
    }
  }

  markStale(index: number): void {
    this.setState(index, 'stale');
  }

  /** A shell unmounted (left `mountRange`) outside the render pipeline: free its backing store. */
  releaseIfLive(index: number): void {
    if (this.state.has(index)) {
      this.cb.releasePage(index);
      this.setState(index, 'blank');
    }
    this.lru.delete(index);
    this.intersecting.delete(index);
    const qi = this.queued.indexOf(index);
    if (qi !== -1) this.queued.splice(qi, 1);
  }

  private setState(index: number, s: PageRenderState): void {
    this.state.set(index, s);
    this.cb.onStateChange?.(index, s);
  }

  private enqueue(index: number): void {
    if (this.queued.includes(index) || this.inFlight.has(index)) return;
    this.setState(index, 'queued');
    this.queued.push(index);
    this.pump();
  }

  private distanceFromCenter(index: number): number {
    const [mf, ml] = this.mountRangeValue;
    const center = (mf + ml) / 2;
    return Math.abs(index - center);
  }

  private pump(): void {
    this.queued.sort((a, b) => this.distanceFromCenter(a) - this.distanceFromCenter(b));
    while (this.inFlight.size < this.maxConcurrent && this.queued.length > 0) {
      const index = this.queued.shift();
      if (index === undefined) break;
      const [mf, ml] = this.mountRangeValue;
      if (index < mf || index > ml) {
        this.setState(index, 'blank');
        continue;
      }
      this.evictIfOverCap(index);
      this.setState(index, 'rendering');
      this.inFlight.add(index);
      this.cb
        .renderPage(index)
        .then(() => {
          this.inFlight.delete(index);
          this.setState(index, 'rendered');
          this.pump();
        })
        .catch(() => {
          this.inFlight.delete(index);
          this.setState(index, 'blank');
          this.pump();
        });
    }
  }

  private evictIfOverCap(protectIndex: number): void {
    while (this.lru.size >= this.maxLive) {
      const exclude = new Set(this.intersecting);
      exclude.add(protectIndex);
      const victim = this.lru.oldestExcluding(exclude);
      if (victim === undefined) break;
      this.lru.delete(victim);
      this.cb.releasePage(victim);
      this.setState(victim, 'blank');
    }
  }
}
