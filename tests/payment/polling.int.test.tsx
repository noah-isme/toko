import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import React, { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePaymentStatusQuery } from '@/entities/payment/api/hooks';
import { setAccessToken } from '@/lib/api/apiClient';
import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';

describe('usePaymentStatusQuery polling guard', () => {
  beforeEach(() => {
    setAccessToken('stale-token');
  });

  afterEach(() => {
    vi.useRealTimers();
    setAccessToken(null);
  });

  it('stops polling and does not retry after a 401', async () => {
    let statusCalls = 0;
    server.use(
      http.get(apiPath('/payments/:orderId/status'), () => {
        statusCalls += 1;
        return HttpResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'invalid token' } },
          { status: 401 },
        );
      }),
      http.post(apiPath('/auth/refresh'), () =>
        HttpResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'no session' } },
          { status: 401 },
        ),
      ),
    );

    // Fake timers must be installed before the hook mounts, otherwise the
    // query's refetch interval is scheduled on the real clock and the
    // advanceTimersByTimeAsync below cannot fire it.
    vi.useFakeTimers({ shouldAdvanceTime: true });

    // Production retry settings: the hook must opt out of retrying on its own.
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePaymentStatusQuery('order-1', { enabled: true }), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.status).toBe(401);
    expect(statusCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(9000);

    expect(statusCalls).toBe(1);
    expect(result.current.failureCount).toBe(1);
  });
});
