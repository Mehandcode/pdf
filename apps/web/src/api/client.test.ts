import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, authApi, projectsApi, readCsrfCookie } from './client';

function mockFetchOnce(init: { ok: boolean; status: number; json: unknown }): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: init.ok,
      status: init.status,
      json: () => Promise.resolve(init.json),
    }),
  );
}

describe('api client — CSRF header attachment', () => {
  beforeEach(() => {
    document.cookie = 'csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the csrf cookie', () => {
    document.cookie = 'csrf=abc123';
    expect(readCsrfCookie()).toBe('abc123');
  });

  it('attaches X-CSRF-Token on non-GET requests when the cookie is present', async () => {
    document.cookie = 'csrf=my-token';
    mockFetchOnce({ ok: true, status: 204, json: {} });

    await authApi.logout();

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((options.headers as Record<string, string>)['X-CSRF-Token']).toBe('my-token');
    expect(options.credentials).toBe('include');
  });

  it('does not attach X-CSRF-Token on GET requests', async () => {
    document.cookie = 'csrf=my-token';
    mockFetchOnce({
      ok: true,
      status: 200,
      json: { projects: [], total: 0 },
    });

    await projectsApi.list();

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((options.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined();
  });
});

describe('api client — error envelope parsing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws a typed ApiError with code/message/details from a non-2xx envelope', async () => {
    mockFetchOnce({
      ok: false,
      status: 401,
      json: { error: { code: 'AUTH_REQUIRED', message: 'Invalid email or password.' } },
    });

    await expect(authApi.login({ email: 'a@b.com', password: 'password123' })).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
      message: 'Invalid email or password.',
      status: 401,
    });
  });

  it('surfaces details from the envelope (e.g. LIMIT_EXCEEDED)', async () => {
    mockFetchOnce({
      ok: false,
      status: 403,
      json: {
        error: {
          code: 'LIMIT_EXCEEDED',
          message: 'Project limit reached.',
          details: { limit: 3, used: 3 },
        },
      },
    });

    try {
      await projectsApi.list();
      expect.unreachable('expected request to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe('LIMIT_EXCEEDED');
      expect(apiErr.details).toEqual({ limit: 3, used: 3 });
    }
  });

  it('falls back to an INTERNAL ApiError when the error body is not a valid envelope', async () => {
    mockFetchOnce({ ok: false, status: 500, json: { oops: true } });

    await expect(projectsApi.list()).rejects.toMatchObject({
      code: 'INTERNAL',
      status: 500,
    });
  });
});
