import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import React, { type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pushMock = vi.fn();
const replaceMock = vi.fn();
const prefetchMock = vi.fn();

vi.mock('next/navigation', async () => {
  const actual = await vi.importActual<typeof import('next/navigation')>('next/navigation');
  return {
    ...actual,
    useRouter: () => ({
      push: pushMock,
      replace: replaceMock,
      prefetch: prefetchMock,
    }),
  };
});

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { id: 'user-1', email: 'test@example.com', name: 'Test User' },
  }),
}));

beforeEach(() => {
  (globalThis as { React?: typeof React }).React = React;
  pushMock.mockClear();
  replaceMock.mockClear();
  prefetchMock.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  // Set a cartId in localStorage so CheckoutPage can find the mock cart
  const mockCart = (globalThis as { __tokoCartMock?: { id: string } }).__tokoCartMock;
  if (mockCart?.id) {
    window.localStorage.setItem('cartId', mockCart.id);
  }
});

import CheckoutPage from '@/app/(storefront)/checkout/page';
import { getAddressListKey } from '@/entities/address/keys';
import { writeGuestAddresses } from '@/entities/address/storage';
import type { Address } from '@/entities/address/types';
import { loadOrderDraft } from '@/entities/checkout/utils/draftStorage';
import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';
import { formatCurrency } from '@/shared/i18n/format';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

describe('CheckoutPage', () => {
  it('selects shipping option and proceeds to confirmation', async () => {
    const seed: Address[] = [
      {
        id: 'addr-primary',
        receiverName: 'Primary User',
        phone: '0811111111',
        addressLine1: 'Jl. Utama',
        city: 'Jakarta',
        province: 'DKI Jakarta',
        postalCode: '12120',
        country: 'ID',
        isDefault: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    writeGuestAddresses(seed);

    server.use(
      http.post(apiPath('/carts/:cartId/quote/shipping'), () =>
        HttpResponse.json({
          data: [
            {
              service: 'REG',
              description: 'JNE Reguler',
              cost: 15000,
              etd: '2-3 Hari',
            },
          ],
        }),
      ),
      http.post(apiPath('/checkout'), () =>
        HttpResponse.json({
          data: {
            orderId: 'order-checkout-1',
            orderNumber: 'ORD-0001',
            status: 'pending_payment',
            total: 250000,
          },
        }),
      ),
    );

    const user = userEvent.setup();
    const queryClient = createQueryClient();
    // Pre-populate queryClient so address list is immediately available
    queryClient.setQueryData(getAddressListKey('user-1'), seed);

    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    }

    render(<CheckoutPage />, { wrapper: Wrapper });

    await waitFor(() => {
      // Scope to the page heading — "Checkout" also appears as the current
      // breadcrumb label, so a bare text match would be ambiguous.
      expect(screen.getByRole('heading', { name: 'Checkout' })).toBeInTheDocument();
    });

    await user.click(
      await screen.findByRole('radio', { name: /primary user/i }, { timeout: 5000 }),
    );

    await waitFor(() => {
      expect(screen.getByText('Opsi Pengiriman')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('radio', { name: /transfer bank/i }));

    const proceedButton = screen.getByRole('button', { name: /bayar sekarang/i });

    await waitFor(() => {
      expect(proceedButton).toBeEnabled();
    });

    await user.click(proceedButton);

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith('/checkout/review?orderId=order-checkout-1');
    });
  });

  describe('server draft totals', () => {
    const seed: Address[] = [
      {
        id: 'addr-primary',
        receiverName: 'Primary User',
        phone: '0811111111',
        addressLine1: 'Jl. Utama',
        city: 'Jakarta',
        province: 'DKI Jakarta',
        postalCode: '12120',
        country: 'ID',
        isDefault: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    // Intl inserts a non-breaking space after "Rp"; Testing Library normalizes it.
    const money = (value: number) => formatCurrency(value).replace(/\u00a0/g, ' ');

    type Totals = {
      subtotal: number;
      discount: number;
      tax: number;
      shipping: number;
      total: number;
    };

    function draftResponse(
      body: { cartId: string; shippingService: string },
      totals: Totals,
      cost = totals.shipping,
    ) {
      return HttpResponse.json(
        {
          data: {
            cartId: body.cartId,
            address: {
              receiverName: 'Primary User',
              phone: '0811111111',
              addressLine1: 'Jl. Utama',
              city: 'Jakarta',
              province: 'DKI Jakarta',
              postalCode: '12120',
              country: 'ID',
            },
            shippingOption: {
              id: body.shippingService,
              courier: 'jne',
              service: 'REG',
              etd: '2-3 Hari',
              cost,
            },
            totals,
          },
        },
        { status: 201 },
      );
    }

    function quoteHandler() {
      return http.post(apiPath('/carts/:cartId/quote/shipping'), () =>
        HttpResponse.json({
          data: [{ service: 'REG', description: 'JNE Reguler', cost: 15000, etd: '2-3 Hari' }],
        }),
      );
    }

    function renderPage() {
      writeGuestAddresses(seed);
      const queryClient = createQueryClient();
      queryClient.setQueryData(getAddressListKey('user-1'), seed);
      function Wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
      }
      render(<CheckoutPage />, { wrapper: Wrapper });
      return userEvent.setup();
    }

    const summary = () => screen.getByText('Ringkasan Pesanan').closest('aside')!;
    const proceedButton = () => screen.getByRole('button', { name: /bayar sekarang/i });

    it('renders draft totals and sends the quoted cost as the expected shippingCost', async () => {
      const draftTotals = {
        subtotal: 300000,
        discount: 0,
        tax: 33000,
        shipping: 15000,
        total: 348000,
      };
      const checkoutBodies: Array<Record<string, unknown>> = [];
      server.use(
        quoteHandler(),
        http.post(apiPath('/checkout/draft'), async ({ request }) =>
          draftResponse((await request.json()) as never, draftTotals),
        ),
        http.post(apiPath('/checkout'), async ({ request }) => {
          checkoutBodies.push((await request.json()) as Record<string, unknown>);
          return HttpResponse.json(
            {
              data: {
                orderId: 'order-draft-1',
                orderNumber: 'ORD-0002',
                status: 'pending_payment',
                total: 348000,
              },
            },
            { status: 201 },
          );
        }),
      );

      const user = renderPage();

      await waitFor(() => expect(within(summary()).getByText(money(348000))).toBeInTheDocument(), {
        timeout: 8000,
      });
      expect(within(summary()).getByText(money(33000))).toBeInTheDocument();

      await waitFor(() => expect(proceedButton()).toBeEnabled());
      await user.click(proceedButton());

      await waitFor(() =>
        expect(replaceMock).toHaveBeenCalledWith('/checkout/review?orderId=order-draft-1'),
      );
      expect(checkoutBodies[0]).toMatchObject({
        shippingAddressId: 'addr-primary',
        shippingService: 'jne-reg',
        shippingCost: 15000,
      });
      // The review page gets the server draft, not browser-computed totals.
      expect(loadOrderDraft('order-draft-1')?.totals).toEqual(draftTotals);
    });

    it('re-quotes and explains SHIPPING_COST_CHANGED instead of ordering', async () => {
      let draftCalls = 0;
      let quoteCalls = 0;
      server.use(
        http.post(apiPath('/carts/:cartId/quote/shipping'), () => {
          quoteCalls += 1;
          return HttpResponse.json({
            data: [{ service: 'REG', description: 'JNE Reguler', cost: 15000, etd: '2-3 Hari' }],
          });
        }),
        http.post(apiPath('/checkout/draft'), async ({ request }) => {
          draftCalls += 1;
          return draftResponse((await request.json()) as never, {
            subtotal: 300000,
            discount: 0,
            tax: 33000,
            shipping: 15000,
            total: 348000,
          });
        }),
        http.post(apiPath('/checkout'), () =>
          HttpResponse.json(
            {
              error: {
                code: 'SHIPPING_COST_CHANGED',
                message: 'shipping cost changed',
                details: { expected: 15000, actual: 18000 },
              },
            },
            { status: 409 },
          ),
        ),
      );

      const user = renderPage();
      await waitFor(() => expect(proceedButton()).toBeEnabled(), { timeout: 8000 });
      const draftsBefore = draftCalls;
      const quotesBefore = quoteCalls;

      await user.click(proceedButton());

      expect(
        await screen.findAllByText(/Ongkos kirim telah diperbarui/i, {}, { timeout: 5000 }),
      ).not.toHaveLength(0);
      await waitFor(() => {
        expect(draftCalls).toBeGreaterThan(draftsBefore);
        expect(quoteCalls).toBeGreaterThan(quotesBefore);
      });
      expect(replaceMock).not.toHaveBeenCalled();
    });

    it('shows a retryable error state when the draft answers SHIPPING_UNAVAILABLE', async () => {
      let failing = true;
      server.use(
        quoteHandler(),
        http.post(apiPath('/checkout/draft'), async ({ request }) => {
          const body = (await request.json()) as never;
          if (failing) {
            return HttpResponse.json(
              {
                error: {
                  code: 'SHIPPING_UNAVAILABLE',
                  message: 'shipping provider failed',
                  details: { retryable: true },
                },
              },
              { status: 502 },
            );
          }
          return draftResponse(body, {
            subtotal: 300000,
            discount: 0,
            tax: 33000,
            shipping: 15000,
            total: 348000,
          });
        }),
      );

      const user = renderPage();

      expect(
        await screen.findByText(/Layanan pengiriman sedang tidak tersedia/i, {}, { timeout: 8000 }),
      ).toBeInTheDocument();
      expect(proceedButton()).toBeDisabled();

      failing = false;
      await user.click(within(summary()).getByRole('button', { name: /coba lagi/i }));

      await waitFor(() => expect(within(summary()).getByText(money(348000))).toBeInTheDocument());
      await waitFor(() => expect(proceedButton()).toBeEnabled());
    });

    it('disables place-order with an explanation when the draft total is zero', async () => {
      server.use(
        quoteHandler(),
        http.post(apiPath('/checkout/draft'), async ({ request }) =>
          draftResponse((await request.json()) as never, {
            subtotal: 0,
            discount: 0,
            tax: 0,
            shipping: 0,
            total: 0,
          }),
        ),
      );

      renderPage();

      expect(
        await screen.findAllByText(/Total pesanan Rp0 tidak dapat dibayar/i, {}, { timeout: 8000 }),
      ).not.toHaveLength(0);
      expect(proceedButton()).toBeDisabled();
    });

    it('maps ORDER_TOTAL_NOT_PAYABLE from checkout to the same explanation', async () => {
      server.use(
        quoteHandler(),
        http.post(apiPath('/checkout/draft'), async ({ request }) =>
          draftResponse((await request.json()) as never, {
            subtotal: 300000,
            discount: 0,
            tax: 33000,
            shipping: 15000,
            total: 348000,
          }),
        ),
        http.post(apiPath('/checkout'), () =>
          HttpResponse.json(
            {
              error: {
                code: 'ORDER_TOTAL_NOT_PAYABLE',
                message: 'order total is not payable',
                details: { total: 0 },
              },
            },
            { status: 409 },
          ),
        ),
      );

      const user = renderPage();
      await waitFor(() => expect(proceedButton()).toBeEnabled(), { timeout: 8000 });
      await user.click(proceedButton());

      expect(
        await screen.findAllByText(/Total pesanan Rp0 tidak dapat dibayar/i, {}, { timeout: 5000 }),
      ).not.toHaveLength(0);
      expect(replaceMock).not.toHaveBeenCalled();
    });
  });
});
