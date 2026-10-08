import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

describe('useCreatePaymentIntentMutation with real API base', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('posts to backend API URL and parses optional fields', async () => {
    // apiClient freezes its base URL at import time, so set the env first and
    // import the hook module afterwards.
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://backend.example.com/api');
    vi.resetModules();
    const { useCreatePaymentIntentMutation } = await import('@/entities/payment/api/hooks');

    const responsePayload = {
      data: {
        provider: 'midtrans' as const,
        token: 'snap-token-987',
        redirectUrl: 'https://snap.example.com/pay/987',
        expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      },
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(responsePayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const queryClient = createQueryClient();

    function Wrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    }

    const { result } = renderHook(() => useCreatePaymentIntentMutation(), { wrapper: Wrapper });

    const payload = {
      orderId: 'order-001',
      channel: 'snap' as const,
    };

    await act(async () => {
      await result.current.mutateAsync(payload);
    });

    await waitFor(() => {
      expect(result.current.data).toMatchObject(responsePayload.data);
    });

    // A CSRF bootstrap GET may precede the intent POST, so locate it by URL/method.
    const intentCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === 'https://backend.example.com/api/payments/intent' && init?.method === 'POST',
    );
    expect(intentCall).toBeDefined();

    const [, options] = intentCall!;
    expect(options).toMatchObject({ method: 'POST', credentials: 'include' });
    const headers = options?.headers as Headers | undefined;

    expect(headers).toBeInstanceOf(Headers);
    expect(headers?.get('Content-Type')).toBe('application/json');
    expect(options?.body).toBe(JSON.stringify(payload));
  });
});
