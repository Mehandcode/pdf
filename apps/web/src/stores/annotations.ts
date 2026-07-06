// Annotations store (01-frontend-pdf-engine.md §12.1). The authoritative annotations array for
// the whole project, plus the co-located `pages` sequence (sequence ops replace both atomically,
// §11/§9.4), selection, and per-tool style defaults. Mutations delegate to the engine's
// `AnnotationOps` (bound at project-load time via `EngineContext`) so per-page undo/redo (§9)
// lives in one place; this store just mirrors the resulting array reactively.
import { create } from 'zustand';
import type { Command } from '@pdfsuite/pdf-engine';
import type { Annotation, PageRef, ToolId } from '@pdfsuite/shared';
import { getEngineContext, hasEngineContext } from '../engine/EngineContext';
import { useProjectStore } from './project';

export interface ToolStyle {
  color: string;
  thickness: number;
  opacity: number;
  fill?: boolean;
}

// Web-only style slots: the ten canonical ToolIds plus 'highlight' (WS1 S3), the filled-box
// preset that commits as a canonical rect { fill:true, thickness:0 }.
export type StyleToolId = ToolId | 'highlight';

const DEFAULT_TOOL_STYLES: Record<StyleToolId, ToolStyle> = {
  pen: { color: '#1a1a1e', thickness: 2, opacity: 1 },
  highlighter: { color: '#ffe066', thickness: 12, opacity: 0.45 },
  'text-highlight': { color: '#ffe066', thickness: 0, opacity: 0.4 },
  'text-underline': { color: '#2f6fed', thickness: 1.5, opacity: 1 },
  'text-strikeout': { color: '#d9433f', thickness: 1.5, opacity: 1 },
  rect: { color: '#2f6fed', thickness: 2, opacity: 1, fill: false },
  comment: { color: '#ffb020', thickness: 0, opacity: 1 },
  link: { color: '#2f6fed', thickness: 0, opacity: 1 },
  signature: { color: '#1a1a1e', thickness: 2.5, opacity: 1 },
  line: { color: '#1a1a1e', thickness: 2, opacity: 1 },
  highlight: { color: '#ffe066', thickness: 0, opacity: 0.35, fill: true },
};

export function defaultToolStyles(): Record<StyleToolId, ToolStyle> {
  return { ...DEFAULT_TOOL_STYLES };
}

interface ByPageCache {
  source: Annotation[];
  map: Map<number, Annotation[]>;
}
let byPageCache: ByPageCache | null = null;
const EMPTY_ANNOTATIONS: Annotation[] = [];

function computeByPage(all: Annotation[], page: number): Annotation[] {
  if (!byPageCache || byPageCache.source !== all) {
    const map = new Map<number, Annotation[]>();
    for (const a of all) {
      const arr = map.get(a.page);
      if (arr) arr.push(a);
      else map.set(a.page, [a]);
    }
    byPageCache = { source: all, map };
  }
  return byPageCache.map.get(page) ?? EMPTY_ANNOTATIONS;
}

interface AnnotationsState {
  annotations: Annotation[];
  pages: PageRef[];
  selection: string[];
  toolStyles: Record<StyleToolId, ToolStyle>;

  byPage(page: number): Annotation[];
  applyCommand(cmd: Command): void;
  undo(page: number): boolean;
  redo(page: number): boolean;
  canUndo(page: number): boolean;
  canRedo(page: number): boolean;
  setSelection(ids: string[]): void;
  setToolStyle(tool: StyleToolId, patch: Partial<ToolStyle>): void;
  /** Used by organizer sequence ops (§9.4/§11.3) to replace pages+annotations atomically. */
  setPagesAndAnnotations(pages: PageRef[], annotations: Annotation[]): void;
  hydrate(pages: PageRef[], annotations: Annotation[]): void;
  reset(): void;
}

export const useAnnotationsStore = create<AnnotationsState>((set, get) => ({
  annotations: [],
  pages: [],
  selection: [],
  toolStyles: defaultToolStyles(),

  byPage(page) {
    return computeByPage(get().annotations, page);
  },

  applyCommand(cmd) {
    getEngineContext().annotationOps.apply(cmd);
    useProjectStore.getState().markDirty('annotations');
  },

  undo(page) {
    const ok = getEngineContext().annotationOps.undo(page);
    if (ok) useProjectStore.getState().markDirty('annotations');
    return ok;
  },

  redo(page) {
    const ok = getEngineContext().annotationOps.redo(page);
    if (ok) useProjectStore.getState().markDirty('annotations');
    return ok;
  },

  canUndo(page) {
    // The editor UI renders while the EngineContext is still being created (project load in
    // flight) — report "nothing to undo" instead of throwing.
    return hasEngineContext() && getEngineContext().annotationOps.canUndo(page);
  },

  canRedo(page) {
    return hasEngineContext() && getEngineContext().annotationOps.canRedo(page);
  },

  setSelection(ids) {
    set({ selection: ids });
  },

  setToolStyle(tool, patch) {
    set((s) => ({ toolStyles: { ...s.toolStyles, [tool]: { ...s.toolStyles[tool], ...patch } } }));
  },

  setPagesAndAnnotations(pages, annotations) {
    set({ pages, annotations, selection: [] });
  },

  hydrate(pages, annotations) {
    set({ pages, annotations, selection: [] });
  },

  reset() {
    set({ annotations: [], pages: [], selection: [], toolStyles: defaultToolStyles() });
  },
}));

/** Binds a fresh `AnnotationOps` (via `createEngineContext`) to this store's array. Exposed for
 * `stores/project.ts#load()`, which owns EngineContext creation timing. */
export function annotationsReadWrite(): { read: () => Annotation[]; write: (next: Annotation[]) => void } {
  return {
    read: () => useAnnotationsStore.getState().annotations,
    write: (next) => useAnnotationsStore.setState({ annotations: next }),
  };
}
