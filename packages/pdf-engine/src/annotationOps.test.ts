import { describe, expect, it } from 'vitest';
import type { Annotation } from '@pdfsuite/shared';
import { AnnotationOps, type Command } from './annotationOps';

function makeAnnotation(id: string, page: number): Annotation {
  return {
    id,
    page,
    author: 'Tester',
    timestamp: '2026-01-01T00:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    color: '#000000',
    thickness: 2,
    opacity: 1,
    content: null,
  };
}

function makeStore() {
  let store: Annotation[] = [];
  return {
    read: () => store,
    write: (next: Annotation[]) => {
      store = next;
    },
    get current() {
      return store;
    },
  };
}

describe('AnnotationOps — add/delete/modify basic apply+undo+redo', () => {
  it('add: apply inserts, undo removes, redo re-inserts', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    const a1 = makeAnnotation('a1', 0);
    ops.apply({ kind: 'add', page: 0, annotations: [a1] });
    expect(store.current.map((a) => a.id)).toEqual(['a1']);
    expect(ops.undo(0)).toBe(true);
    expect(store.current).toEqual([]);
    expect(ops.redo(0)).toBe(true);
    expect(store.current.map((a) => a.id)).toEqual(['a1']);
  });

  it('delete: apply removes, undo re-inserts (re-appended, position not preserved)', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    const a1 = makeAnnotation('a1', 0);
    ops.apply({ kind: 'add', page: 0, annotations: [a1] });
    ops.apply({ kind: 'delete', page: 0, annotations: [a1] });
    expect(store.current).toEqual([]);
    expect(ops.undo(0)).toBe(true);
    expect(store.current.map((a) => a.id)).toEqual(['a1']);
  });

  it('modify: apply replaces before->after by id, undo restores before (incl. timestamp)', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    const before = makeAnnotation('a1', 0);
    const after: Annotation = { ...before, color: '#FFFFFF', timestamp: '2026-02-02T00:00:00.000Z' };
    ops.apply({ kind: 'add', page: 0, annotations: [before] });
    ops.apply({ kind: 'modify', page: 0, before: [before], after: [after] });
    expect(store.current[0].color).toBe('#FFFFFF');
    ops.undo(0);
    expect(store.current[0].color).toBe('#000000');
    expect(store.current[0].timestamp).toBe('2026-01-01T00:00:00.000Z');
    ops.redo(0);
    expect(store.current[0].color).toBe('#FFFFFF');
  });

  it('erase: apply removes `removed` + appends `added`; undo/redo invert exactly', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    const original = makeAnnotation('a1', 0);
    const frag1 = makeAnnotation('a1-frag1', 0);
    const frag2 = makeAnnotation('a1-frag2', 0);
    ops.apply({ kind: 'add', page: 0, annotations: [original] });
    ops.apply({ kind: 'erase', page: 0, removed: [original], added: [frag1, frag2] });
    expect(store.current.map((a) => a.id).sort()).toEqual(['a1-frag1', 'a1-frag2']);
    ops.undo(0);
    expect(store.current.map((a) => a.id)).toEqual(['a1']);
    ops.redo(0);
    expect(store.current.map((a) => a.id).sort()).toEqual(['a1-frag1', 'a1-frag2']);
  });
});

describe('AnnotationOps — per-page isolation (the pinned interleaving contract)', () => {
  it('drawing on page 5 then page 7 then undo on page 5 undoes only the page-5 stroke', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    const a5 = makeAnnotation('page5-stroke', 5);
    const a7 = makeAnnotation('page7-stroke', 7);
    ops.apply({ kind: 'add', page: 5, annotations: [a5] });
    ops.apply({ kind: 'add', page: 7, annotations: [a7] });

    expect(ops.undo(5)).toBe(true);

    const remainingIds = store.current.map((a) => a.id);
    expect(remainingIds).toEqual(['page7-stroke']); // page5 stroke undone, page7 intact
    expect(ops.canUndo(5)).toBe(false);
    expect(ops.canUndo(7)).toBe(true);
  });

  it('redo stacks are independent per page and unaffected by other pages activity', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    ops.apply({ kind: 'add', page: 1, annotations: [makeAnnotation('p1', 1)] });
    ops.apply({ kind: 'add', page: 2, annotations: [makeAnnotation('p2', 2)] });
    ops.undo(1);
    expect(ops.canRedo(1)).toBe(true);
    expect(ops.canRedo(2)).toBe(false);
    // activity on page2 must not disturb page1's redo stack
    ops.apply({ kind: 'add', page: 2, annotations: [makeAnnotation('p2b', 2)] });
    expect(ops.canRedo(1)).toBe(true);
    ops.redo(1);
    expect(store.current.some((a) => a.id === 'p1')).toBe(true);
  });

  it('a new apply on a page truncates that page redo stack only', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    ops.apply({ kind: 'add', page: 0, annotations: [makeAnnotation('a', 0)] });
    ops.undo(0);
    expect(ops.canRedo(0)).toBe(true);
    ops.apply({ kind: 'add', page: 0, annotations: [makeAnnotation('b', 0)] });
    expect(ops.canRedo(0)).toBe(false);
  });
});

describe('AnnotationOps — clearPage', () => {
  it('clearPage removes all annotations of that page only, and is undoable restoring originals', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    const p0a = makeAnnotation('p0a', 0);
    const p0b = makeAnnotation('p0b', 0);
    const p1a = makeAnnotation('p1a', 1);
    ops.apply({ kind: 'add', page: 0, annotations: [p0a, p0b] });
    ops.apply({ kind: 'add', page: 1, annotations: [p1a] });

    ops.clearPage(0);
    expect(store.current.map((a) => a.id)).toEqual(['p1a']);

    expect(ops.undo(0)).toBe(true);
    const ids = store.current.map((a) => a.id).sort();
    expect(ids).toEqual(['p0a', 'p0b', 'p1a']);
    // original ids/timestamps preserved exactly
    const restored = store.current.find((a) => a.id === 'p0a')!;
    expect(restored.timestamp).toBe(p0a.timestamp);
  });
});

describe('AnnotationOps — stack limit and resetAllStacks', () => {
  it('caps the undo stack at 100 entries per page, dropping the oldest', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    for (let i = 0; i < 150; i++) {
      ops.apply({ kind: 'add', page: 0, annotations: [makeAnnotation(`a${i}`, 0)] });
    }
    let undone = 0;
    while (ops.undo(0)) undone++;
    expect(undone).toBe(100);
  });

  it('resetAllStacks clears undo/redo for all pages (called after pageSequence ops)', () => {
    const store = makeStore();
    const ops = new AnnotationOps(store.read, store.write);
    ops.apply({ kind: 'add', page: 0, annotations: [makeAnnotation('a', 0)] });
    ops.apply({ kind: 'add', page: 1, annotations: [makeAnnotation('b', 1)] });
    ops.resetAllStacks();
    expect(ops.canUndo(0)).toBe(false);
    expect(ops.canUndo(1)).toBe(false);
  });
});

describe('AnnotationOps — Command type discriminates on kind', () => {
  it('accepts all five command kinds', () => {
    const kinds: Command['kind'][] = ['add', 'delete', 'modify', 'erase', 'clearPage'];
    expect(kinds).toHaveLength(5);
  });
});
