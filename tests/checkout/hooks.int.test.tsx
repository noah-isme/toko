import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import React, { type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { useCartQuery } from '@/entities/cart/hooks';
import {
  getCheckoutErrorKey,
  useCheckoutDraftQuery,
  useCheckoutMutation,
  useShippingQuoteMutation,
} from '@/entities/checkout/api/hooks';
import type { ShippingOption } from '@/entities/checkout/api/hooks';
import type { ApiClientError } from '@/lib/api/apiClient';
import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

describe('checkout mutations', () => {
  it('retrieves shipping options and completes checkout', async () => {
    const queryClient = createQueryClient();

    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    }

    const { result: cartResult } = renderHook(() => useCartQuery(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(cartResult.current.isSuccess).toBe(true);
    });

    const cartId = cartResult.current.data!.id;
    const validAddress = {
      receiverName: 'Jane Doe',
      phone: '08123456789',
      addressLine1: 'Jl. Senopati No. 12',
      addressLine2: '',
      city: 'Jakarta Selatan',
      province: 'DKI Jakarta',
      postalCode: '12120',
      country: 'Indonesia',
    };

    const { result: quoteResult } = renderHook(() => useShippingQuoteMutation(), {
      wrapper: Wrapper,
    });

    let shippingOptions: ShippingOption[] = [];

    await act(async () => {
      shippingOptions = await quoteResult.current.mutateAsync({
        cartId,
        address: validAddress,
      });
    });

    expect(Array.isArray(shippingOptions)).toBe(true);
    expect(shippingOptions).toHaveLength(3);

    const selectedOption = shippingOptions[0]!;

    const { result: checkoutResult } = renderHook(() => useCheckoutMutation(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await checkoutResult.current.mutateAsync({
        cartId,
        shippingAddressId: 'addr-1',
        shippingService: selectedOption.id,
        shippingCost: selectedOption.cost,
        paymentMethod: 'bank_transfer',
      });
    });

    await waitFor(() => {
      expect(checkoutResult.current.isSuccess).toBe(true);
      expect(checkoutResult.current.data?.orderId).toBeTruthy();
    });
  });

  function wrapperFor(queryClient: QueryClient) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    };
  }

  it('prices the draft on the server from shippingService', async () => {
    const wrapper = wrapperFor(createQueryClient());
    const { result } = renderHook(
      () =>
        useCheckoutDraftQuery({
          cartId: 'cart-1',
          shippingAddressId: 'addr-1',
          shippingService: 'jne-yes',
          cartVersion: 'v1',
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const draft = result.current.data!;
    // The mock prices like the API: the YES rate from the quote fixture, 11% tax
    // (floored) on subtotal minus discount, total = taxable + tax + shipping.
    expect(draft.shippingOption).toMatchObject({ id: 'jne-yes', service: 'YES', cost: 35000 });
    const { subtotal, discount, tax, shipping, total } = draft.totals;
    expect(shipping).toBe(35000);
    expect(tax).toBe(Math.floor(((subtotal - discount) * 1100) / 10000));
    expect(total).toBe(subtotal - discount + tax + shipping);
  });

  it('does not request a draft until address and shipping service are chosen', async () => {
    let calls = 0;
    server.use(
      http.post(apiPath('/checkout/draft'), () => {
        calls += 1;
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    const wrapper = wrapperFor(createQueryClient());
    const { result } = renderHook(
      () =>
        useCheckoutDraftQuery({
          cartId: 'cart-1',
          shippingAddressId: 'addr-1',
          shippingService: null,
          cartVersion: 'v1',
        }),
      { wrapper },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current.fetchStatus).toBe('idle');
    expect(calls).toBe(0);
  });

  it('surfaces SHIPPING_UNAVAILABLE from the draft as a known error', async () => {
    server.use(
      http.post(apiPath('/checkout/draft'), () =>
        HttpResponse.json(
          {
            error: {
              code: 'SHIPPING_UNAVAILABLE',
              message: 'shipping provider failed',
              details: { retryable: true },
            },
          },
          { status: 502 },
        ),
      ),
    );
    const wrapper = wrapperFor(createQueryClient());
    const { result } = renderHook(
      () =>
        useCheckoutDraftQuery({
          cartId: 'cart-1',
          shippingAddressId: 'addr-1',
          shippingService: 'jne-reg',
          cartVersion: 'v1',
        }),
      { wrapper },
    );

    // 5xx is retried once before the query reports the error.
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(result.current.error?.status).toBe(502);
    expect(getCheckoutErrorKey(result.current.error)).toBe('shippingUnavailable');
  });

  it('refuses a stale shippingCost with SHIPPING_COST_CHANGED and orders nothing', async () => {
    const wrapper = wrapperFor(createQueryClient());
    const { result } = renderHook(() => useCheckoutMutation(), { wrapper });

    let caught: ApiClientError | undefined;
    await act(async () => {
      try {
        await result.current.mutateAsync({
          cartId: 'cart-1',
          shippingAddressId: 'addr-1',
          shippingService: 'jne-reg',
          shippingCost: 1,
          paymentMethod: 'bank_transfer',
        });
      } catch (error) {
        caught = error as ApiClientError;
      }
    });

    expect(caught?.status).toBe(409);
    expect(caught?.code).toBe('SHIPPING_COST_CHANGED');
    expect(caught?.details).toMatchObject({ expected: 1, actual: 15000 });
    expect(getCheckoutErrorKey(caught)).toBe('shippingCostChanged');
  });

  it('orders without shippingCost, letting the server price shipping', async () => {
    const wrapper = wrapperFor(createQueryClient());
    const { result } = renderHook(() => useCheckoutMutation(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        cartId: 'cart-1',
        shippingAddressId: 'addr-1',
        shippingService: 'jne-reg',
        paymentMethod: 'bank_transfer',
      });
    });

    await waitFor(() => expect(result.current.data?.orderId).toBeTruthy());
  });

  it('maps ORDER_TOTAL_NOT_PAYABLE to its catalog key', () => {
    expect(getCheckoutErrorKey({ code: 'ORDER_TOTAL_NOT_PAYABLE' })).toBe('totalNotPayable');
    expect(getCheckoutErrorKey({ code: 'SOMETHING_ELSE' })).toBeNull();
    expect(getCheckoutErrorKey(null)).toBeNull();
  });
});
