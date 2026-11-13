import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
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
    useRouter: () => ({ push: pushMock, replace: replaceMock, prefetch: prefetchMock }),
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
});

import CheckoutPage from '@/app/(storefront)/checkout/page';
import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';
import { formatCurrency } from '@/shared/i18n/format';

// Intl inserts a non-breaking space after "Rp"; Testing Library normalizes it to
// a plain space, so expected strings have to be normalized the same way.
function money(value: number) {
  return formatCurrency(value).replace(/\u00a0/g, ' ');
}

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function Wrapper({ client, children }: { client: QueryClient; children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('Checkout tax comes from the API, not a hardcoded 11%', () => {
  it('renders the server-computed tax value from the checkout draft', async () => {
    // subtotal 200000, tax 30000 == 15%. Browser arithmetic would compute
    // Math.round(200000 * 0.11) = 22000. Asserting 30000 proves the draft value wins.
    const apiCart = {
      id: 'cart-tax-1',
      anonId: null,
      voucher: null,
      currency: 'IDR',
      pricing: { subtotal: 200000, discount: 0, tax: 0, shipping: 0, total: 200000 },
      items: [
        {
          id: 'item-1',
          productId: 'prod-1',
          title: 'Contoh Produk',
          slug: 'contoh-produk',
          qty: 2,
          unitPrice: 100000,
          subtotal: 200000,
          imageUrl: undefined,
        },
      ],
    };

    server.use(
      http.get(apiPath('/carts'), () => HttpResponse.json({ data: apiCart })),
      http.get(apiPath('/carts/:cartId'), () => HttpResponse.json({ data: apiCart })),
      http.post(apiPath('/checkout/draft'), async ({ request }) => {
        const body = (await request.json()) as { cartId: string; shippingService: string };
        return HttpResponse.json(
          {
            data: {
              cartId: body.cartId,
              address: {
                receiverName: 'Tax Tester',
                phone: '0811',
                addressLine1: 'Jl. Pajak',
                city: 'Jakarta',
                province: 'DKI Jakarta',
                postalCode: '10110',
                country: 'Indonesia',
              },
              shippingOption: {
                id: body.shippingService,
                courier: 'jne',
                service: 'REG',
                etd: '2-3 days',
                cost: 15000,
              },
              totals: { subtotal: 200000, discount: 0, tax: 30000, shipping: 15000, total: 245000 },
            },
          },
          { status: 201 },
        );
      }),
    );

    const queryClient = createQueryClient();
    render(<CheckoutPage />, {
      wrapper: ({ children }) => <Wrapper client={queryClient}>{children}</Wrapper>,
    });

    // tax 30000 on a taxable base of 200000 == 15%, so the label is derived as
    // "Pajak (15%)" — itself proof the rate is not the hardcoded 11% fallback.
    const taxLabel = await screen.findByText('Pajak (15%)', {}, { timeout: 8000 });
    const taxRow = taxLabel.closest('div')!;
    expect(within(taxRow).getByText(money(30000))).toBeInTheDocument();
    // The 11% browser arithmetic (Rp 22.000) must not appear anywhere.
    expect(screen.queryByText(money(22000))).not.toBeInTheDocument();
    expect(screen.queryByText('Pajak (11%)')).not.toBeInTheDocument();

    const subtotalRow = screen.getByText('Subtotal').closest('div')!;
    expect(subtotalRow).toHaveTextContent(money(200000));
  });
});
