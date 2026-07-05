// Session store (foundation §5.3 auth). Tracks the current user, bootstraps from
// GET /api/auth/me on app load, and exposes login/register/logout actions. This is advisory UI
// state only — the server is the source of truth for every request that matters (§1.2 P3).
import { create } from 'zustand';
import type { UserDTO } from '@pdfsuite/shared';
import { ApiError, authApi } from '../api/client';

export type SessionStatus = 'idle' | 'loading' | 'authenticated' | 'unauthenticated';

interface SessionState {
  user: UserDTO | null;
  status: SessionStatus;
  error: string | null;

  /** Called once at app startup: resolves the current session, if any, from the cookie. */
  bootstrap(): Promise<void>;
  login(email: string, password: string): Promise<void>;
  register(email: string, password: string, displayName: string): Promise<void>;
  logout(): Promise<void>;
  clearError(): void;
}

export const useSessionStore = create<SessionState>((set) => ({
  user: null,
  status: 'idle',
  error: null,

  async bootstrap() {
    set({ status: 'loading', error: null });
    try {
      const { user } = await authApi.me();
      set({ user, status: 'authenticated' });
    } catch (err) {
      // AUTH_REQUIRED (no/expired session) is the expected unauthenticated path, not an error.
      if (err instanceof ApiError && err.code === 'AUTH_REQUIRED') {
        set({ user: null, status: 'unauthenticated' });
        return;
      }
      set({ user: null, status: 'unauthenticated', error: toMessage(err) });
    }
  },

  async login(email, password) {
    set({ error: null });
    try {
      const { user } = await authApi.login({ email, password });
      set({ user, status: 'authenticated' });
    } catch (err) {
      set({ error: toMessage(err) });
      throw err;
    }
  },

  async register(email, password, displayName) {
    set({ error: null });
    try {
      const { user } = await authApi.register({ email, password, displayName });
      set({ user, status: 'authenticated' });
    } catch (err) {
      set({ error: toMessage(err) });
      throw err;
    }
  },

  async logout() {
    try {
      await authApi.logout();
    } finally {
      set({ user: null, status: 'unauthenticated' });
    }
  },

  clearError() {
    set({ error: null });
  },
}));

function toMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
