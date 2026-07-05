import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';

const authApiMock = vi.hoisted(() => ({
  me: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, authApi: authApiMock };
});

import { useSessionStore } from './session';

const user = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'a@b.com',
  displayName: 'Ada',
  createdAt: new Date().toISOString(),
};

describe('session store', () => {
  beforeEach(() => {
    useSessionStore.setState({ user: null, status: 'idle', error: null });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('bootstrap() resolves to authenticated when a session exists', async () => {
    authApiMock.me.mockResolvedValue({ user });

    await useSessionStore.getState().bootstrap();

    expect(useSessionStore.getState().status).toBe('authenticated');
    expect(useSessionStore.getState().user).toEqual(user);
  });

  it('bootstrap() resolves to unauthenticated (no error) on AUTH_REQUIRED', async () => {
    authApiMock.me.mockRejectedValue(new ApiError('AUTH_REQUIRED', 'Authentication required.', 401));

    await useSessionStore.getState().bootstrap();

    const state = useSessionStore.getState();
    expect(state.status).toBe('unauthenticated');
    expect(state.user).toBeNull();
    expect(state.error).toBeNull();
  });

  it('login() sets the user and authenticated status on success', async () => {
    authApiMock.login.mockResolvedValue({ user });

    await useSessionStore.getState().login('a@b.com', 'password123');

    const state = useSessionStore.getState();
    expect(state.status).toBe('authenticated');
    expect(state.user).toEqual(user);
  });

  it('login() surfaces the error message and rethrows on failure', async () => {
    authApiMock.login.mockRejectedValue(new ApiError('AUTH_REQUIRED', 'Invalid email or password.', 401));

    await expect(useSessionStore.getState().login('a@b.com', 'wrong')).rejects.toBeInstanceOf(ApiError);

    expect(useSessionStore.getState().error).toBe('Invalid email or password.');
  });

  it('logout() clears the user even if the request fails', async () => {
    useSessionStore.setState({ user, status: 'authenticated', error: null });
    authApiMock.logout.mockRejectedValue(new Error('network error'));

    await expect(useSessionStore.getState().logout()).rejects.toThrow('network error');

    const state = useSessionStore.getState();
    expect(state.user).toBeNull();
    expect(state.status).toBe('unauthenticated');
  });
});
