import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import React, { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  useCreatePaymentIntentMutation,
  usePaymentStatusQuery,
} from '@/entities/payment/api/hooks';
import { setAccessToken } from '@/lib/api/apiClient';
import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';
import { useToast } from '@/shared/ui/toast';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

describe('payment hooks', () => {
  // Both hooks require auth; a token (and the preset CSRF cookie) means the adapter
  // makes no bootstrap or refresh request that MSW would reject.
  beforeEach(() => {
    setAccessToken('test-token');
  });

  afterEach(() => {
    setAccessToken(null);
  });

  it('creates a payment intent and resolves to paid status', async () => {
    const orderId = 'order-test-123';
    const queryClient = createQueryClient();

    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    }

    const { result: intentResult } = renderHook(() => useCreatePaymentIntentMutation(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await intentResult.current.mutateAsync({
        orderId,
        channel: 'snap',
      });
    });

    await waitFor(() => {
      expect(intentResult.current.data).toBeDefined();
      expect(intentResult.current.data).toMatchObject({
        provider: 'midtrans',
      });
    });

    const { result: statusResult } = renderHook(
      () => usePaymentStatusQuery(orderId, { enabled: true }),
      {
        wrapper: Wrapper,
      },
    );

    await waitFor(() => {
      expect(statusResult.current.data?.status).toBe('PENDING');
    });

    await act(async () => {
      await statusResult.current.refetch();
    });

    await waitFor(() => {
      expect(statusResult.current.data?.status).toBe('PAID');
    });
  });

  describe('create intent idempotency', () => {
    const cachedIntent = {
      provider: 'midtrans',
      token: 'cached-token',
      redirectUrl: 'https://mock.pay/redirect/cached',
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    };

    function setup(queryClient = createQueryClient()) {
      function Wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
      }
      const hook = renderHook(
        () => ({ mutation: useCreatePaymentIntentMutation(), toast: useToast() }),
        { wrapper: Wrapper },
      );
      return { queryClient, ...hook };
    }

    beforeEach(() => {
      renderHook(() => useToast()).result.current.dismiss();
    });

    function respondConflict(code: string) {
      server.use(
        http.post(apiPath('/payments/intent'), () =>
          HttpResponse.json({ error: { code, message: code } }, { status: 409 }),
        ),
      );
    }

    it('sends an Idempotency-Key header on the intent POST', async () => {
      const seen: Array<string | null> = [];
      server.use(
        http.post(apiPath('/payments/intent'), ({ request }) => {
          seen.push(request.headers.get('Idempotency-Key'));
          return HttpResponse.json({ data: cachedIntent });
        }),
      );
      const { result } = setup();

      await act(async () => {
        await result.current.mutation.mutateAsync({ orderId: 'order-1', channel: 'snap' });
      });

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/^payment-intent:order-1:[0-9a-f-]{36}$/);
    });

    it('uses a different key for each sequential mutation', async () => {
      const seen: Array<string | null> = [];
      server.use(
        http.post(apiPath('/payments/intent'), ({ request }) => {
          seen.push(request.headers.get('Idempotency-Key'));
          return HttpResponse.json({ data: cachedIntent });
        }),
      );
      const { result } = setup();

      for (let i = 0; i < 2; i += 1) {
        await act(async () => {
          await result.current.mutation.mutateAsync({ orderId: 'order-1', channel: 'snap' });
        });
      }

      expect(seen).toHaveLength(2);
      expect(seen[0]).toBeTruthy();
      expect(seen[1]).toBeTruthy();
      expect(seen[0]).not.toBe(seen[1]);
    });

    it('stays silent on 409 IDEMPOTENT_REPLAY and keeps the cached intent', async () => {
      respondConflict('IDEMPOTENT_REPLAY');
      const queryClient = createQueryClient();
      queryClient.setQueryData(['payment', 'intent'], { status: 'idle', data: cachedIntent });
      const { result } = setup(queryClient);

      await act(async () => {
        await result.current.mutation
          .mutateAsync({ orderId: 'order-1', channel: 'snap' })
          .catch(() => undefined);
      });

      const titles = result.current.toast.toasts.map((t) => t.title);
      expect(titles).not.toContain('Gagal membuat pembayaran');
      expect(result.current.toast.toasts.some((t) => t.action)).toBe(false);
      expect(result.current.toast.toasts.some((t) => t.duration === Infinity)).toBe(false);
      expect(queryClient.getQueryData(['payment', 'intent'])).toEqual({
        status: 'idle',
        data: cachedIntent,
      });
    });

    it('shows only the neutral toast on 409 INTENT_IN_PROGRESS', async () => {
      respondConflict('INTENT_IN_PROGRESS');
      const { result } = setup();

      await act(async () => {
        await result.current.mutation
          .mutateAsync({ orderId: 'order-1', channel: 'snap' })
          .catch(() => undefined);
      });

      const toasts = result.current.toast.toasts;
      expect(toasts.map((t) => t.title)).not.toContain('Gagal membuat pembayaran');
      expect(toasts.some((t) => t.variant === 'destructive')).toBe(false);
      expect(toasts.some((t) => t.action)).toBe(false);
      // The Infinity-duration processing toast must be replaced, not left behind.
      expect(
        toasts.some(
          (t) => t.id.startsWith('payment-intent-progress-') && t.title === 'Memproses pembayaran…',
        ),
      ).toBe(false);
      expect(toasts.every((t) => Number.isFinite(t.duration ?? 0))).toBe(true);
      expect(
        toasts.some((t) =>
          `${t.title ?? ''} ${t.description ?? ''}`.includes(
            'Pembayaran untuk pesanan ini sedang diproses. Mohon tunggu beberapa detik.',
          ),
        ),
      ).toBe(true);
    });
  });
});
