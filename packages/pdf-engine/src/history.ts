// history.ts — NavigationHistory<M> (01-frontend-pdf-engine.md §4.3). Generic, framework-free
// back/forward stack: Stage 2 instantiates it as NavigationHistory<{page:number}> (implicitly, via
// the `meta` field being unused) and Stage 6 compare reuses it verbatim as
// NavigationHistory<{pairIndex, hunkIndex}> (02-export-compare.md §9.3).
export type NavEntryKind = 'jump' | 'link' | 'thumbnail' | 'search' | 'diff' | 'adjacent';

export interface NavEntry<M = unknown> {
  seq: number; // monotonically increasing, unique for the session; browser-sync key
  kind: NavEntryKind;
  page: number; // 0-based index into pages[]
  scrollFrac: number; // §3.4 fracY within the page at time of *leaving* the entry
  browserSync: boolean; // true for kinds jump|link|thumbnail
  meta?: M;
}

const CAP = 100;

export class NavigationHistory<M = unknown> {
  private entries: NavEntry<M>[] = [];
  private index = -1;
  private nextSeq = 0;

  /**
   * Truncate the forward branch (entries after index), append, advance. Coalesce: if the new
   * entry has the same page as current AND kind==='adjacent', update current in place instead of
   * pushing. Cap: 100 entries (drop oldest).
   */
  push(e: Omit<NavEntry<M>, 'seq'>): NavEntry<M> {
    const current = this.entries[this.index];
    if (current && e.kind === 'adjacent' && current.page === e.page) {
      current.kind = e.kind;
      current.scrollFrac = e.scrollFrac;
      current.browserSync = e.browserSync;
      current.meta = e.meta;
      return current;
    }

    // Branch-truncate: a new push after one or more `back`s destroys the old forward branch.
    this.entries.length = this.index + 1;
    const entry: NavEntry<M> = { ...e, seq: this.nextSeq };
    this.nextSeq += 1;
    this.entries.push(entry);
    this.index = this.entries.length - 1;

    if (this.entries.length > CAP) {
      const drop = this.entries.length - CAP;
      this.entries.splice(0, drop);
      this.index -= drop;
    }
    return entry;
  }

  /** Persist where the user is before moving away. */
  updateCurrent(patch: { page?: number; scrollFrac?: number }): void {
    const current = this.entries[this.index];
    if (!current) return;
    if (patch.page !== undefined) current.page = patch.page;
    if (patch.scrollFrac !== undefined) current.scrollFrac = patch.scrollFrac;
  }

  back(): NavEntry<M> | null {
    if (this.index > 0) {
      this.index -= 1;
      return this.entries[this.index];
    }
    return null;
  }

  forward(): NavEntry<M> | null {
    if (this.index < this.entries.length - 1) {
      this.index += 1;
      return this.entries[this.index];
    }
    return null;
  }

  canBack(): boolean {
    return this.index > 0;
  }

  canForward(): boolean {
    return this.index < this.entries.length - 1;
  }

  current(): NavEntry<M> | null {
    return this.entries[this.index] ?? null;
  }

  /**
   * popstate integration: move the pointer to the entry with this seq (any direction). Returns
   * null if seq unknown (evicted by cap / different document). Never calls history.go itself.
   */
  goToSeq(seq: number): NavEntry<M> | null {
    const i = this.entries.findIndex((entry) => entry.seq === seq);
    if (i === -1) return null;
    this.index = i;
    return this.entries[i];
  }

  /** For tests/devtools. */
  snapshot(): { entries: NavEntry<M>[]; index: number } {
    return { entries: this.entries.map((e) => ({ ...e })), index: this.index };
  }
}
