import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ApiClientError, getAccessToken, setAccessToken } from '../apiClient';
import { authApi } from '../services/auth';

import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';

const credentials = { name: 'Jane', email: 'jane@example.com', password: 'SecurePass123' };
const user = {
  id: 'u-1',
  name: 'Jane',
  email: 'jane@example.com',
  emailVerified: false,
  createdAt: '2026-01-01T00:00:00Z',
};

function mockRegister(calls: string[], bodies: unknown[]) {
  return http.post(apiPath('/auth/register'), async ({ request }) => {
    calls.push('register');
    bodies.push(await request.json());
    return HttpResponse.json({ data: user }, { status: 201 });
  });
}

describe('authApi.register', () => {
  beforeEach(() => setAccessToken(null));
  afterEach(() => setAccessToken(null));

  it('registers, then logs in with the same credentials', async () => {
    const calls: string[] = [];
    const bodies: unknown[] = [];
    server.use(
      mockRegister(calls, bodies),
      http.post(apiPath('/auth/login'), async ({ request }) => {
        calls.push('login');
        bodies.push(await request.json());
        return HttpResponse.json({ data: { user, accessToken: 'login-token' } });
      }),
    );

    const result = await authApi.register(credentials);

    expect(calls).toEqual(['register', 'login']);
    expect(bodies[1]).toEqual({ email: credentials.email, password: credentials.password });
    expect(result).toMatchObject({ user, accessToken: 'login-token' });
    expect(getAccessToken()).toBe('login-token');
  });

  it('rejects on register 409 without calling login', async () => {
    const calls: string[] = [];
    server.use(
      http.post(apiPath('/auth/register'), () => {
        calls.push('register');
        return HttpResponse.json(
          { error: { code: 'EMAIL_EXISTS', message: 'Email already registered' } },
          { status: 409 },
        );
      }),
      http.post(apiPath('/auth/login'), () => {
        calls.push('login');
        return HttpResponse.json({ data: { user, accessToken: 'x' } });
      }),
    );

    await expect(authApi.register(credentials)).rejects.toMatchObject({ status: 409 });
    expect(calls).toEqual(['register']);
    expect(getAccessToken()).toBeNull();
  });

  describe('when the follow-up login fails', () => {
    const cases: Array<[string, () => Response, number | undefined]> = [
      [
        '401',
        () =>
          HttpResponse.json(
            { error: { code: 'INVALID_CREDENTIALS', message: 'no' } },
            { status: 401 },
          ),
        undefined,
      ],
      [
        '429',
        () =>
          HttpResponse.json({ error: { code: 'RATE_LIMITED', message: 'slow' } }, { status: 429 }),
        429,
      ],
      ['network error', () => HttpResponse.error(), undefined],
    ];

    it.each(cases)('rejects with REGISTERED_LOGIN_FAILED on %s', async (_label, respond) => {
      server.use(
        mockRegister([], []),
        http.post(apiPath('/auth/login'), () => respond()),
      );

      const error = await authApi.register(credentials).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).code).toBe('REGISTERED_LOGIN_FAILED');
      expect((error as Error & { cause?: unknown }).cause).toBeDefined();
      expect(getAccessToken()).toBeNull();
    });
  });
});
