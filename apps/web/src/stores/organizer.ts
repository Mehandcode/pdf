// Organizer store (01-frontend-pdf-engine.md §11, §12.1, A-SPELLING). Holds UI state (open/
// variant/selection) plus the organizer-level snapshot undo (§9.4): page-sequence ops are pure
// `pageSequence.ts` functions run through `applySequenceOp`, which snapshots the pre-op
// `{pages, annotations}`, writes the result into `annotationsStore` atomically, resets the
// per-page annotation undo/redo stacks (stale after a re-index), and marks the project dirty.
import { create } from 'zustand';
import type { SequenceState } from '@pdfsuite/pdf-engine';
import type { PageRef } from '@pdfsuite/shared';
import { getEngineContext } from '../engine/EngineContext';
import { useAnnotationsStore } from './annotations';
import { useObjectsStore } from './objects';
import { useProjectStore } from './project';

const SNAPSHOT_CAP = 50;

export type OrganizerVariant = 'grid' | 'rail';

interface OrganizerState {
  open: boolean;
  variant: OrganizerVariant;
  selectedPageIds: string[];
  lastClickedId: string | null;
  undoStack: SequenceState[];
  redoStack: SequenceState[];

  setOpen(open: boolean): void;
  setVariant(variant: OrganizerVariant): void;
  setSelection(ids: string[]): void;
  toggleOne(id: string): void;
  selectRange(pages: PageRef[], anchorId: string, targetId: string): void;
  selectAll(pages: PageRef[]): void;
  clearSelection(): void;
  setLastClicked(id: string | null): void;

  applySequenceOp(op: (s: SequenceState) => SequenceState): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  reset(): void;
}

function currentSequenceState(): SequenceState {
  const s = useAnnotationsStore.getState();
  // Objects ride along so page-sequence ops remap object.page in lockstep and the organizer's
  // snapshot undo restores objects too (WS2).
  return { pages: s.pages, annotations: s.annotations, objects: useObjectsStore.getState().objects };
}

function commitSequenceState(next: SequenceState): void {
  useAnnotationsStore.getState().setPagesAndAnnotations(next.pages, next.annotations);
  useObjectsStore.getState().setFromSequence(next.objects ?? []);
  getEngineContext().annotationOps.resetAllStacks();
  useProjectStore.getState().markDirty('pages');
}

export const useOrganizerStore = create<OrganizerState>((set, get) => ({
  open: false,
  variant: 'grid',
  selectedPageIds: [],
  lastClickedId: null,
  undoStack: [],
  redoStack: [],

  setOpen(open) {
    set({ open });
  },
  setVariant(variant) {
    set({ variant });
  },
  setSelection(ids) {
    set({ selectedPageIds: ids });
  },
  toggleOne(id) {
    set((s) => ({
      selectedPageIds: s.selectedPageIds.includes(id)
        ? s.selectedPageIds.filter((x) => x !== id)
        : [...s.selectedPageIds, id],
      lastClickedId: id,
    }));
  },
  selectRange(pages, anchorId, targetId) {
    const ids = pages.map((p) => p.id);
    const a = ids.indexOf(anchorId);
    const b = ids.indexOf(targetId);
    if (a === -1 || b === -1) return;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    set({ selectedPageIds: ids.slice(lo, hi + 1), lastClickedId: targetId });
  },
  selectAll(pages) {
    set({ selectedPageIds: pages.map((p) => p.id) });
  },
  clearSelection() {
    set({ selectedPageIds: [], lastClickedId: null });
  },
  setLastClicked(id) {
    set({ lastClickedId: id });
  },

  applySequenceOp(op) {
    const before = currentSequenceState();
    const after = op(before);
    set((s) => {
      const undoStack = [...s.undoStack, before];
      if (undoStack.length > SNAPSHOT_CAP) undoStack.shift();
      return { undoStack, redoStack: [], selectedPageIds: [] };
    });
    commitSequenceState(after);
  },

  undo() {
    const s = get();
    const prev = s.undoStack[s.undoStack.length - 1];
    if (!prev) return;
    const current = currentSequenceState();
    set({ undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, current] });
    commitSequenceState(prev);
  },

  redo() {
    const s = get();
    const next = s.redoStack[s.redoStack.length - 1];
    if (!next) return;
    const current = currentSequenceState();
    set({ redoStack: s.redoStack.slice(0, -1), undoStack: [...s.undoStack, current] });
    commitSequenceState(next);
  },

  canUndo() {
    return get().undoStack.length > 0;
  },
  canRedo() {
    return get().redoStack.length > 0;
  },

  reset() {
    set({
      open: false,
      variant: 'grid',
      selectedPageIds: [],
      lastClickedId: null,
      undoStack: [],
      redoStack: [],
    });
  },
}));
