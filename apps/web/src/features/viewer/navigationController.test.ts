import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NavigationHistory } from '@pdfsuite/pdf-engine';
import { NavigationBridge } from './navigationController';

describe('NavigationBridge (§4.5 loop-avoidance invariants)', () => {
  beforeEach(() => {
    history.replaceState(null, '', '#');
  });

  function setup() {
    const nav = new NavigationHistory<{ page: number }>();
    nav.push({ kind: 'jump', page: 0, scrollFrac: 0, browserSync: true });
    const applied: number[] = [];
    const bridge = new NavigationBridge({
      projectId: 'proj-1',
      nav,
      apply: (entry) => applied.push(entry.page),
      currentPos: () => ({ page: nav.current()?.page ?? 0, scrollFrac: 0 }),
    });
    return { nav, bridge, applied };
  }

  it('apply() never pushes: uiBack does not grow the entries array', () => {
    const { nav, bridge } = setup();
    nav.push({ kind: 'jump', page: 5, scrollFrac: 0, browserSync: true });
    bridge.onPush(nav.current()!);
    const before = nav.snapshot().entries.length;
    bridge.uiBack();
    expect(nav.snapshot().entries.length).toBe(before);
    bridge.destroy();
  });

  it('every history.go() we issue is swallowed by exactly one popstate (no double-apply)', async () => {
    const { nav, bridge, applied } = setup();
    nav.push({ kind: 'jump', page: 5, scrollFrac: 0, browserSync: true });
    bridge.onPush(nav.current()!);
    nav.push({ kind: 'jump', page: 9, scrollFrac: 0, browserSync: true });
    bridge.onPush(nav.current()!);

    applied.length = 0;
    bridge.uiBack(); // internal step 9 -> 5, browser history.go(-1) issued (from=page9 was sync)
    // Let the browser's async popstate fire.
    await new Promise((r) => setTimeout(r, 0));

    // Exactly the internal apply() from uiBack — the resulting popstate must have been swallowed,
    // not caused a second apply().
    expect(applied).toEqual([5]);
    bridge.destroy();
  });

  it('goToSeq only moves the pointer — never calls history.go itself (no extra hop)', async () => {
    const { nav, bridge } = setup();
    nav.push({ kind: 'jump', page: 5, scrollFrac: 0, browserSync: true });
    bridge.onPush(nav.current()!);
    const goSpy = vi.spyOn(history, 'go');
    bridge.uiBack();
    await new Promise((r) => setTimeout(r, 0));
    // uiBack() itself issues exactly one history.go(-1); the resulting popstate handler must not
    // issue a second one (it only calls nav.goToSeq, per the class's implementation).
    expect(goSpy).toHaveBeenCalledTimes(1);
    goSpy.mockRestore();
    bridge.destroy();
  });

  it('a genuine browser back (not caused by us) reaches goToSeq and applies the right entry', () => {
    const { nav, bridge, applied } = setup();
    nav.push({ kind: 'jump', page: 5, scrollFrac: 0, browserSync: true });
    const entry5 = nav.current()!;
    bridge.onPush(entry5);

    applied.length = 0;
    // Simulate the browser dispatching a popstate for a state we pushed earlier (user pressed the
    // native back button — NOT preceded by one of our own history.go() calls).
    window.dispatchEvent(new PopStateEvent('popstate', { state: { pdfNav: { projectId: 'proj-1', seq: 0 } } }));
    expect(applied).toEqual([0]);
    bridge.destroy();
  });

  it('ignores popstate events for a different project (route-level nav)', () => {
    const { bridge, applied } = setup();
    window.dispatchEvent(new PopStateEvent('popstate', { state: { pdfNav: { projectId: 'other', seq: 0 } } }));
    expect(applied).toEqual([]);
    bridge.destroy();
  });
});
