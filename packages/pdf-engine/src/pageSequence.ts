// pageSequence.ts — page-ordering operations + atomic annotation.page remap
// (01-frontend-pdf-engine.md §11.3; foundation §4.6 canonical binding rule).
//
// All ops are pure: (state) -> state. Every op is expressed as a provenance list ("slots") and
// funneled through one remapper (`remap`) — a single code path is the single test focus.
import type { Annotation, DocObject, PageRef } from '@pdfsuite/shared';

export interface SequenceState {
  pages: PageRef[];
  annotations: Annotation[];
  /** WS2 — non-annotation page objects. Optional so existing callers (annotations-only) are
   *  unaffected; when present, `object.page` is remapped/dropped in lockstep with annotations. */
  objects?: DocObject[];
}

/**
 * Remap the `page` index of a paged item list through a moved/duplicated slot mapping. Deleted
 * pages drop their items (§4.6); duplicated pages copy items with fresh ids. Shared by annotations
 * and objects so both stay bound to the same page indices.
 */
function remapPaged<T extends { id: string; page: number }>(
  items: readonly T[],
  indexMap: Map<number, number>,
  dupTargets: Map<number, number[]>,
): T[] {
  const out: T[] = [];
  for (const it of items) {
    const ni = indexMap.get(it.page);
    if (ni !== undefined) out.push(ni === it.page ? it : { ...it, page: ni });
    const dups = dupTargets.get(it.page);
    if (dups) for (const d of dups) out.push({ ...it, id: crypto.randomUUID(), page: d });
  }
  return out;
}

type Slot = { kind: 'moved'; from: number } | { kind: 'duplicated'; from: number } | { kind: 'new' };

function remap(state: SequenceState, slots: Slot[], makePageRef: (slot: Slot, newIndex: number) => PageRef): SequenceState {
  const newPages = slots.map((slot, i) => makePageRef(slot, i));

  const indexMap = new Map<number, number>(); // 'moved' slots — each old index appears <= once
  const dupTargets = new Map<number, number[]>(); // 'duplicated' slots

  slots.forEach((slot, newIdx) => {
    if (slot.kind === 'moved') {
      indexMap.set(slot.from, newIdx);
    } else if (slot.kind === 'duplicated') {
      const arr = dupTargets.get(slot.from);
      if (arr) arr.push(newIdx);
      else dupTargets.set(slot.from, [newIdx]);
    }
  });

  return {
    pages: newPages,
    annotations: remapPaged(state.annotations, indexMap, dupTargets),
    objects: remapPaged(state.objects ?? [], indexMap, dupTargets),
  };
}

function movedRef(state: SequenceState, slot: Slot): PageRef {
  return state.pages[(slot as { from: number }).from];
}

/**
 * `to`: index in the ORIGINAL (pre-removal) array before which the moved page should land — i.e.
 * the gap index in the array as currently displayed (matches an organizer drop-indicator gap).
 * Adjusted for the removal shift when `to > from`.
 */
export function movePage(s: SequenceState, from: number, to: number): SequenceState {
  const order = s.pages.map((_, i) => i);
  const [moved] = order.splice(from, 1);
  const adjustedTo = to > from ? to - 1 : to;
  order.splice(adjustedTo, 0, moved);
  const slots: Slot[] = order.map((oldIdx) => ({ kind: 'moved', from: oldIdx }));
  return remap(s, slots, (slot) => movedRef(s, slot));
}

/**
 * `indices`: ascending, deduped. `insertAt`: index in the ORIGINAL array before which the block
 * lands. Relative order of moved pages is preserved.
 */
export function multiMove(s: SequenceState, indices: number[], insertAt: number): SequenceState {
  const sortedIndices = Array.from(new Set(indices)).sort((a, b) => a - b);
  const idxSet = new Set(sortedIndices);
  const remaining = s.pages.map((_, i) => i).filter((i) => !idxSet.has(i));
  const countRemovedBefore = sortedIndices.filter((i) => i < insertAt).length;
  const insertPos = insertAt - countRemovedBefore;
  const order = [...remaining.slice(0, insertPos), ...sortedIndices, ...remaining.slice(insertPos)];
  const slots: Slot[] = order.map((oldIdx) => ({ kind: 'moved', from: oldIdx }));
  return remap(s, slots, (slot) => movedRef(s, slot));
}

/** delta applied clockwise, additive mod 360 onto each PageRef.rotation. Annotations untouched. */
export function rotatePages(s: SequenceState, indices: number[], delta: 90 | 180 | 270): SequenceState {
  const idxSet = new Set(indices);
  const slots: Slot[] = s.pages.map((_, i) => ({ kind: 'moved', from: i }));
  return remap(s, slots, (slot) => {
    const from = (slot as { from: number }).from;
    const original = s.pages[from];
    if (!idxSet.has(from)) return original;
    const rotation = ((original.rotation + delta) % 360) as PageRef['rotation'];
    return { ...original, rotation };
  });
}

/**
 * Copy inserted immediately after each source index; new PageRef.id; annotations deep-copied with
 * fresh ids (fresh timestamps NOT set — copies keep original timestamps/authors).
 */
export function duplicatePages(s: SequenceState, indices: number[]): SequenceState {
  const idxSet = new Set(indices);
  const slots: Slot[] = [];
  s.pages.forEach((_, i) => {
    slots.push({ kind: 'moved', from: i });
    if (idxSet.has(i)) slots.push({ kind: 'duplicated', from: i });
  });
  return remap(s, slots, (slot) => {
    const from = (slot as { from: number }).from;
    if (slot.kind === 'duplicated') {
      return { ...s.pages[from], id: crypto.randomUUID() };
    }
    return s.pages[from];
  });
}

/** Removes pages and their annotations. Guard: result must keep >=1 page (throws otherwise). */
export function deletePages(s: SequenceState, indices: number[]): SequenceState {
  const idxSet = new Set(indices);
  if (s.pages.length - idxSet.size < 1) {
    throw new Error('deletePages: result must keep at least one page');
  }
  const order = s.pages.map((_, i) => i).filter((i) => !idxSet.has(i));
  const slots: Slot[] = order.map((oldIdx) => ({ kind: 'moved', from: oldIdx }));
  return remap(s, slots, (slot) => movedRef(s, slot));
}

/** Insert PageRefs for documentId's sourcePageIndices at position `at` (rotation 0, fresh ids). */
export function insertMerged(
  s: SequenceState,
  at: number,
  documentId: string,
  sourcePageIndices: number[],
): SequenceState {
  const oldOrder = s.pages.map((_, i) => i);
  const before: Slot[] = oldOrder.slice(0, at).map((oldIdx) => ({ kind: 'moved', from: oldIdx }));
  const after: Slot[] = oldOrder.slice(at).map((oldIdx) => ({ kind: 'moved', from: oldIdx }));
  const inserted: Slot[] = sourcePageIndices.map(() => ({ kind: 'new' }));
  const slots: Slot[] = [...before, ...inserted, ...after];

  let newK = 0;
  return remap(s, slots, (slot) => {
    if (slot.kind === 'new') {
      const sourcePageIndex = sourcePageIndices[newK];
      newK += 1;
      return { id: crypto.randomUUID(), documentId, sourcePageIndex, rotation: 0 };
    }
    return movedRef(s, slot);
  });
}
