// Project store (foundation §5.3 projects). Holds the currently open project (as loaded from
// GET /api/projects/:id) and a dirty flag for unsaved local edits. Phase 3B/3C wire the
// viewer/annotate/organizer stores to call `markDirty()` on every edit and `load`/save flows to
// clear it.
import { create } from 'zustand';
import type { ProjectDTO } from '@pdfsuite/shared';
import { projectsApi } from '../api/client';

interface ProjectState {
  current: ProjectDTO | null;
  loading: boolean;
  error: string | null;
  dirty: boolean;

  load(id: string): Promise<void>;
  setCurrent(dto: ProjectDTO): void;
  /** `reason` is informational (which subsystem dirtied the project); the flag itself is boolean. */
  markDirty(reason?: string): void;
  clearDirty(): void;
  reset(): void;
}

export const useProjectStore = create<ProjectState>((set) => ({
  current: null,
  loading: false,
  error: null,
  dirty: false,

  async load(id) {
    set({ loading: true, error: null });
    try {
      const dto = await projectsApi.get(id);
      set({ current: dto, loading: false, dirty: false });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : 'Failed to load project.' });
      throw err;
    }
  },

  setCurrent(dto) {
    set({ current: dto, dirty: false });
  },

  markDirty(_reason?: string) {
    set({ dirty: true });
  },

  clearDirty() {
    set({ dirty: false });
  },

  reset() {
    set({ current: null, loading: false, error: null, dirty: false });
  },
}));
