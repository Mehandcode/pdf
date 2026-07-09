// Objects store (WS2) — the project's page objects (inserted images now; text/blur/redaction
// later), plus a snapshot undo/redo for object edits (add/move/resize/rotate/delete). Page-sequence
// ops (organizer) own a separate snapshot that also carries objects and resets these stacks, exactly
// as they reset the per-page annotation stacks. Mutations mark the project dirty; buildPayload reads
// `objects` live from here.
import { create } from 'zustand';
import type { DocObject, FontFamily, ImageCompression, RectPts } from '@pdfsuite/shared';
import { useProjectStore } from './project';

const SNAPSHOT_CAP = 100;

/**
 * Fields an object edit can change, additively across all DocObject variants (each patch field
 * only applies to the variants that declare it — e.g. `radiusPt` is blur-only, `fill`/`label` are
 * redaction-only — but `update` doesn't discriminate by `type` before merging, matching the schema's
 * additive-union design; §WS3).
 */
export interface ObjectPatch {
  bounds?: RectPts;
  rotation?: number;
  opacity?: number;
  processedAssetId?: string;
  compression?: ImageCompression;
  radiusPt?: number;
  fill?: string;
  label?: string;
  // WS4/Task 7 — text object fields (TextObjectSchema).
  content?: string;
  fontFamily?: FontFamily;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number;
}

interface ObjectsState {
  objects: DocObject[];
  selectedId: string | null;
  undoStack: DocObject[][];
  redoStack: DocObject[][];

  byPage(page: number): DocObject[];
  /** Load from a project (no undo entry). */
  hydrate(objects: DocObject[]): void;
  /** Replace after a page-sequence op (organizer owns that undo; reset ours). */
  setFromSequence(objects: DocObject[]): void;
  add(obj: DocObject): void;
  /** Add several objects as ONE undo step (Task 9 — a page's worth of OCR/born-digital text
   * objects lands as a single snapshot, not one per line). Selection is cleared (no single "the
   * new one" to focus, unlike the single-object `add`). No-op for an empty batch. */
  addMany(objs: DocObject[]): void;
  update(id: string, patch: ObjectPatch): void;
  remove(id: string): void;
  select(id: string | null): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  reset(): void;
}

function markDirty(): void {
  useProjectStore.getState().markDirty('objects');
}

export const useObjectsStore = create<ObjectsState>((set, get) => ({
  objects: [],
  selectedId: null,
  undoStack: [],
  redoStack: [],

  byPage(page) {
    return get().objects.filter((o) => o.page === page);
  },

  hydrate(objects) {
    set({ objects, selectedId: null, undoStack: [], redoStack: [] });
  },

  setFromSequence(objects) {
    set({ objects, selectedId: null, undoStack: [], redoStack: [] });
  },

  add(obj) {
    set((s) => ({
      undoStack: [...s.undoStack, s.objects].slice(-SNAPSHOT_CAP),
      redoStack: [],
      objects: [...s.objects, obj],
      selectedId: obj.id,
    }));
    markDirty();
  },

  addMany(objs) {
    if (objs.length === 0) return;
    set((s) => ({
      undoStack: [...s.undoStack, s.objects].slice(-SNAPSHOT_CAP),
      redoStack: [],
      objects: [...s.objects, ...objs],
      selectedId: null,
    }));
    markDirty();
  },

  update(id, patch) {
    set((s) => ({
      undoStack: [...s.undoStack, s.objects].slice(-SNAPSHOT_CAP),
      redoStack: [],
      objects: s.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)),
    }));
    markDirty();
  },

  remove(id) {
    set((s) => ({
      undoStack: [...s.undoStack, s.objects].slice(-SNAPSHOT_CAP),
      redoStack: [],
      objects: s.objects.filter((o) => o.id !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
    }));
    markDirty();
  },

  select(id) {
    set({ selectedId: id });
  },

  undo() {
    const s = get();
    const prev = s.undoStack[s.undoStack.length - 1];
    if (!prev) return false;
    set({ undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, s.objects], objects: prev, selectedId: null });
    markDirty();
    return true;
  },

  redo() {
    const s = get();
    const next = s.redoStack[s.redoStack.length - 1];
    if (!next) return false;
    set({ redoStack: s.redoStack.slice(0, -1), undoStack: [...s.undoStack, s.objects], objects: next, selectedId: null });
    markDirty();
    return true;
  },

  canUndo() {
    return get().undoStack.length > 0;
  },
  canRedo() {
    return get().redoStack.length > 0;
  },

  reset() {
    set({ objects: [], selectedId: null, undoStack: [], redoStack: [] });
  },
}));
