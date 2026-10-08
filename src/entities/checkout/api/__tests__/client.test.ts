import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchWithCreds } from '../client';

import { setAccessToken } from '@/lib/api/apiClient';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('fetchWithCreds (apiClient adapter)', () => {
  beforeEach(() => {
    setAccessToken('tok');
    document.cookie = 'X-CSRF-Token=csrf-test; Path=/';
  });

  afterEach(() => {
    setAccessToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends Bearer, JSON content type, credentials and CSRF on POST', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { ok: true } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchWithCreds('/payments/intent', {
      method: 'POST',
      body: { orderId: 'o-1' },
    });

    expect(result).toEqual({ data: { ok: true } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/payments\/intent$/);
    expect(init.credentials).toBe('include');
    expect(init.body).toBe(JSON.stringify({ orderId: 'o-1' }));
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer tok');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-test');
  });

  it('sends the tenant header when a tenant is configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_TENANT_ID', 'tenant-42');
    vi.resetModules();
    const { fetchWithCreds: fresh } = await import('../client');
    const { setAccessToken: freshSetToken } = await import('@/lib/api/apiClient');
    freshSetToken('tok');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: {} }));
    vi.stubGlobal('fetch', fetchMock);

    await fresh('/payments/x/status');

    const headers = fetchMock.mock.calls[0][1].headers as Headers;
    expect(headers.get('X-Tenant-ID')).toBe('tenant-42');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('carries the Bearer header on GET requests too', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { status: 'PENDING' } }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchWithCreds('/payments/x/status');

    const [, init] = fetchMock.mock.calls[0];
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer tok');
    expect(init.credentials).toBe('include');
  });

  it('surfaces an HTTP error as the legacy { error, status } shape', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'token expired' } }, 401),
      )
      // refresh attempt fails, so the original 401 is surfaced
      .mockResolvedValue(jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'no' } }, 401));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWithCreds('/payments/x/status')).rejects.toEqual({
      error: { code: 'UNAUTHORIZED', message: 'token expired' },
      status: 401,
    });
  });
});
