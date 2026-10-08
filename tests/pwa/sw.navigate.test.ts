// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

type FetchHandler = (event: {
  request: FakeRequest;
  respondWith: (p: Promise<unknown>) => void;
}) => void;

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
  headers: { get: (name: string) => string | null };
}

const swSource = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');

function request(
  path: string,
  opts: { mode?: string; headers?: Record<string, string> } = {},
): FakeRequest {
  const headers = Object.fromEntries(
    Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    url: `https://toko.test${path}`,
    method: 'GET',
    mode: opts.mode ?? 'cors',
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  };
}

function setup(fetchImpl: () => Promise<unknown>) {
  const handlers: Record<string, FetchHandler> = {};
  const put = vi.fn();
  const cached: Record<string, string> = {
    'https://toko.test/products': 'stale-products',
    'https://toko.test/': 'precached-root',
    'https://toko.test/_next/static/app.js': 'cached-static',
  };
  const caches = {
    match: vi.fn(async (req: FakeRequest | string) => {
      const key = typeof req === 'string' ? `https://toko.test${req}` : req.url;
      return cached[key];
    }),
    open: vi.fn(async () => ({ put, addAll: vi.fn() })),
    keys: vi.fn(async () => []),
    delete: vi.fn(),
  };
  const fetchMock = vi.fn(fetchImpl);
  const self = {
    addEventListener: (type: string, fn: FetchHandler) => {
      handlers[type] = fn;
    },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
    registration: {},
  };
  vm.runInNewContext(swSource, { self, caches, fetch: fetchMock, URL, console, clients: {} });

  async function dispatch(req: FakeRequest) {
    let responded: Promise<unknown> | undefined;
    handlers.fetch({ request: req, respondWith: (p) => (responded = p) });
    expect(responded).toBeDefined();
    return responded;
  }
  return { dispatch, fetchMock, put };
}

describe('public/sw.js fetch handler', () => {
  it('serves navigations from the network and never caches them', async () => {
    const fresh = { ok: true, redirected: false, clone: () => fresh, tag: 'fresh' };
    const { dispatch, fetchMock, put } = setup(async () => fresh);

    const res = await dispatch(request('/products', { mode: 'navigate' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res).toBe(fresh);
    expect(put).not.toHaveBeenCalled();
  });

  it('falls back to the precached root, not a stale page, when offline', async () => {
    const { dispatch } = setup(async () => {
      throw new Error('offline');
    });

    const res = await dispatch(request('/products', { mode: 'navigate' }));

    expect(res).toBe('precached-root');
  });

  it.each([
    ['_rsc query', request('/products?_rsc=abc')],
    ['RSC header', request('/products', { headers: { RSC: '1' } })],
    ['text/html accept', request('/products', { headers: { accept: 'text/html,*/*' } })],
  ])('treats %s like a navigation', async (_label, req) => {
    const fresh = { ok: true, redirected: false, clone: () => fresh };
    const { dispatch, fetchMock, put } = setup(async () => fresh);

    const res = await dispatch(req);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res).toBe(fresh);
    expect(put).not.toHaveBeenCalled();
  });

  it('returns a redirected response exactly as fetched', async () => {
    const redirected = {
      ok: true,
      redirected: true,
      url: 'https://toko.test/login',
      clone: vi.fn(),
    };
    const { dispatch, put } = setup(async () => redirected);

    const res = await dispatch(request('/account', { mode: 'navigate' }));

    expect(res).toBe(redirected);
    expect(redirected.clone).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('keeps cache-first for static assets', async () => {
    const { dispatch, fetchMock } = setup(async () => ({ ok: true }));

    const res = await dispatch(request('/_next/static/app.js'));

    expect(res).toBe('cached-static');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
