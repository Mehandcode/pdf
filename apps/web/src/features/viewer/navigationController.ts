// Browser pushState/popstate <-> NavigationHistory bridge (01-frontend-pdf-engine.md §4.5). Lives
// in the viewer feature (not pdf-engine, which stays framework-free). Only `browserSync` entries
// (jump/link/thumbnail) mirror into browser history; `back()`/`forward()` on `NavigationHistory`
// move exactly one internal step per press (prev/next never push — §4.4 — so, in practice, every
// pushed entry is `browserSync`, matching the "k∈{0,1}" note in §4.5 invariant 4).
import type { NavEntry, NavigationHistory } from '@pdfsuite/pdf-engine';

export interface NavigationBridgeOptions<M> {
  projectId: string;
  nav: NavigationHistory<M>;
  /** Scroll to this entry. MUST NOT call push()/updateCurrent() (loop-avoidance invariant 1). */
  apply: (entry: NavEntry<M>) => void;
  /** Where the user currently is, for `updateCurrent()` before navigating away. */
  currentPos: () => { page: number; scrollFrac: number };
}

/** popstate `state.pdfNav` payload shape (§4.5). */
interface PdfNavState {
  projectId: string;
  seq: number;
}

function readPdfNavState(state: unknown): PdfNavState | undefined {
  if (!state || typeof state !== 'object') return undefined;
  const pdfNav = (state as { pdfNav?: unknown }).pdfNav;
  if (!pdfNav || typeof pdfNav !== 'object') return undefined;
  const { projectId, seq } = pdfNav as Partial<PdfNavState>;
  if (typeof projectId !== 'string' || typeof seq !== 'number') return undefined;
  return { projectId, seq };
}

export class NavigationBridge<M> {
  private ignorePopstate = 0;
  private readonly handlePopState = (ev: PopStateEvent): void => {
    this.onPopState(ev);
  };

  constructor(private readonly opts: NavigationBridgeOptions<M>) {
    window.addEventListener('popstate', this.handlePopState);
  }

  destroy(): void {
    window.removeEventListener('popstate', this.handlePopState);
  }

  /** Call immediately after every `nav.push(...)` that produced a sync entry. */
  onPush(entry: NavEntry<M>): void {
    if (entry.browserSync) {
      history.pushState(
        { pdfNav: { projectId: this.opts.projectId, seq: entry.seq } },
        '',
        `#page=${entry.page + 1}`,
      );
    }
  }

  uiBack(): NavEntry<M> | null {
    const { nav, currentPos, apply } = this.opts;
    nav.updateCurrent(currentPos());
    const from = nav.current();
    const target = nav.back();
    if (!target) return null;
    apply(target);
    if (from?.browserSync) {
      this.ignorePopstate += 1;
      history.go(-1);
    }
    return target;
  }

  uiForward(): NavEntry<M> | null {
    const { nav, currentPos, apply } = this.opts;
    nav.updateCurrent(currentPos());
    const from = nav.current();
    const target = nav.forward();
    if (!target) return null;
    apply(target);
    if (from?.browserSync) {
      this.ignorePopstate += 1;
      history.go(1);
    }
    return target;
  }

  private onPopState(ev: PopStateEvent): void {
    if (this.ignorePopstate > 0) {
      this.ignorePopstate -= 1;
      return;
    }
    const state = readPdfNavState(ev.state);
    if (!state || state.projectId !== this.opts.projectId) return; // route-level nav: let the router handle it

    const { nav, currentPos, apply } = this.opts;
    nav.updateCurrent(currentPos());
    const entry = nav.goToSeq(state.seq);
    if (entry) {
      apply(entry);
      return;
    }
    // Evicted by the 100-entry cap: fall back to the hash so we still land on the right page.
    const match = /#page=(\d+)/.exec(location.hash);
    if (match) {
      const page = Math.max(0, parseInt(match[1], 10) - 1);
      apply({ seq: -1, kind: 'jump', page, scrollFrac: 0, browserSync: true } as NavEntry<M>);
    }
  }
}
