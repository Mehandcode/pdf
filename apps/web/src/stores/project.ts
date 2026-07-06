// Project store (foundation §5.3 projects; 01-frontend-pdf-engine.md §12.1, §12.3). Holds the
// currently open project (as loaded from GET /api/projects/:id), dirty tracking for unsaved local
// edits, and the Save / Save As / 409-conflict flows. `buildPayload()` is the ONLY payload
// builder: it assembles the client-authoritative ProjectPayload from this store (name/settings/
// docMetadata), the annotations store (pages + annotations) and the viewer store (client-pinned
// settings keys, §12.5).
import { create } from 'zustand';
import type { ProjectDTO, ProjectPayload } from '@pdfsuite/shared';
import { ApiError, projectsApi } from '../api/client';
import { useAnnotationsStore } from './annotations';
import { useObjectsStore } from './objects';
import { useViewerStore } from './viewer';

export type SaveState = 'idle' | 'saving' | 'conflict' | 'error';

interface ProjectState {
  current: ProjectDTO | null;
  loading: boolean;
  error: string | null;
  dirty: boolean;
  saveState: SaveState;
  saveError: string | null;
  lastSavedAt: string | null;

  load(id: string): Promise<void>;
  setCurrent(dto: ProjectDTO): void;
  /** Assembles the full save payload from all stores (§12.1 "the ONLY payload builder"). */
  buildPayload(): ProjectPayload;
  /** PUT save with optimistic concurrency. Resolves to the resulting save state (§12.3). */
  save(): Promise<'saved' | 'conflict' | 'error'>;
  /** 409 resolution "Overwrite": refetch the fresh updatedAt, then re-PUT (§12.3). */
  overwrite(): Promise<'saved' | 'conflict' | 'error'>;
  /** Save As → POST /api/projects/:id/copy; returns the new project (original untouched). */
  saveAs(name: string): Promise<ProjectDTO>;
  dismissConflict(): void;
  /** `reason` is informational (which subsystem dirtied the project); the flag itself is boolean. */
  markDirty(reason?: string): void;
  clearDirty(): void;
  reset(): void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  current: null,
  loading: false,
  error: null,
  dirty: false,
  saveState: 'idle',
  saveError: null,
  lastSavedAt: null,

  async load(id) {
    set({ loading: true, error: null });
    try {
      const dto = await projectsApi.get(id);
      set({ current: dto, loading: false, dirty: false, saveState: 'idle', saveError: null });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : 'Failed to load project.' });
      throw err;
    }
  },

  setCurrent(dto) {
    set({ current: dto, dirty: false });
  },

  buildPayload() {
    const dto = get().current;
    if (!dto) throw new Error('No project loaded.');
    const { pages, annotations } = useAnnotationsStore.getState();
    const viewer = useViewerStore.getState();
    return {
      name: dto.name,
      pages,
      annotations,
      // WS2: live page objects (images) from the objects store, remapped in lockstep with pages.
      objects: useObjectsStore.getState().objects,
      // Client-pinned settings keys (§12.5); unknown keys preserved round-trip via the spread.
      settings: {
        ...dto.settings,
        zoomMode: viewer.zoomMode,
        lastPage: viewer.currentPage,
        sidebarOpen: viewer.sidebarOpen,
      },
      docMetadata: dto.docMetadata,
      schemaVersion: 1,
    };
  },

  async save() {
    const dto = get().current;
    if (!dto) return 'error';
    set({ saveState: 'saving', saveError: null });
    try {
      const fresh = await projectsApi.save(dto.id, { ...get().buildPayload(), baseUpdatedAt: dto.updatedAt });
      set({ current: fresh, dirty: false, saveState: 'idle', lastSavedAt: fresh.updatedAt });
      return 'saved';
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        set({ saveState: 'conflict' });
        return 'conflict';
      }
      set({ saveState: 'error', saveError: err instanceof Error ? err.message : 'Save failed.' });
      return 'error';
    }
  },

  async overwrite() {
    const dto = get().current;
    if (!dto) return 'error';
    set({ saveState: 'saving', saveError: null });
    try {
      // Fetch only to learn the fresh updatedAt (§12.3 overwrite path), then re-PUT our payload.
      const remote = await projectsApi.get(dto.id);
      const fresh = await projectsApi.save(dto.id, { ...get().buildPayload(), baseUpdatedAt: remote.updatedAt });
      set({ current: fresh, dirty: false, saveState: 'idle', lastSavedAt: fresh.updatedAt });
      return 'saved';
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        set({ saveState: 'conflict' });
        return 'conflict';
      }
      set({ saveState: 'error', saveError: err instanceof Error ? err.message : 'Save failed.' });
      return 'error';
    }
  },

  async saveAs(name) {
    const dto = get().current;
    if (!dto) throw new Error('No project loaded.');
    return projectsApi.copy(dto.id, name);
  },

  dismissConflict() {
    set((s) => (s.saveState === 'conflict' ? { saveState: 'idle' } : {}));
  },

  markDirty(_reason?: string) {
    set({ dirty: true });
  },

  clearDirty() {
    set({ dirty: false });
  },

  reset() {
    set({
      current: null,
      loading: false,
      error: null,
      dirty: false,
      saveState: 'idle',
      saveError: null,
      lastSavedAt: null,
    });
  },
}));
