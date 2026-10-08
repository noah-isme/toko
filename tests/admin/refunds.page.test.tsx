import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AdminRefundsPage from '@/app/(admin)/admin/refunds/page';
import {
  mockRefundNeededPayments,
  resetMockRefundNeededPayments,
} from '@/mocks/handlers.customerOperations';
import { server } from '@/mocks/server';
import { apiPath } from '@/mocks/utils';
import { Toaster, useToast } from '@/shared/ui/toast';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/admin/refunds',
}));

// The admin layout gates on an admin session; the page itself is rendered here
// as an authenticated admin would see it.
vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { id: 'admin-1', name: 'Admin', email: 'admin@toko.com', role: 'admin' },
  }),
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AdminRefundsPage />
      <Toaster />
    </QueryClientProvider>,
  );
}

function rowFor(orderNumber: string) {
  const cell = screen.getByRole('link', { name: orderNumber });
  const row = cell.closest('tr');
  if (!row) throw new Error(`row for ${orderNumber} not found`);
  return row;
}

beforeEach(() => {
  resetMockRefundNeededPayments();
});

afterEach(() => {
  resetMockRefundNeededPayments();
  const { result, unmount } = renderHook(() => useToast());
  act(() => result.current.dismiss());
  unmount();
});

describe('AdminRefundsPage', () => {
  it('lists every refund-needed payment with rupiah amounts', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: 'ORD-20261001-0001' })).toBeInTheDocument();
    const first = rowFor('ORD-20261001-0001');
    const second = rowFor('ORD-20261002-0002');

    expect(within(first).getByText(/Rp\s?249\.000/)).toBeInTheDocument();
    expect(within(first).getByText('Dibatalkan')).toBeInTheDocument();
    expect(within(first).getByText('budi@example.com')).toBeInTheDocument();
    expect(within(second).getByText(/Rp\s?1\.500\.000/)).toBeInTheDocument();
    expect(within(second).getByText('Menunggu Pembayaran')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ORD-20261001-0001' })).toHaveAttribute(
      'href',
      '/admin/orders?search=ORD-20261001-0001',
    );
  });

  it('marks a payment refunded after confirmation and removes the row', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('link', { name: 'ORD-20261001-0001' });
    await user.click(
      within(rowFor('ORD-20261001-0001')).getByRole('button', { name: 'Tandai sudah direfund' }),
    );

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('ORD-20261001-0001')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Ya, tandai sudah direfund' }));

    expect(await screen.findByText('Pembayaran ditandai sudah direfund')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'ORD-20261001-0001' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: 'ORD-20261002-0002' })).toBeInTheDocument();
    expect(mockRefundNeededPayments.map((payment) => payment.orderNumber)).toEqual([
      'ORD-20261002-0002',
    ]);
  });

  it('shows an error toast and keeps the row when the server answers 409', async () => {
    server.use(
      http.post(apiPath('/admin/payments/:paymentId/mark-refunded'), () =>
        HttpResponse.json(
          {
            error: {
              code: 'NOT_REFUNDABLE',
              message: 'payment is not in the refund-needed set',
            },
          },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('link', { name: 'ORD-20261001-0001' });
    await user.click(
      within(rowFor('ORD-20261001-0001')).getByRole('button', { name: 'Tandai sudah direfund' }),
    );
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Ya, tandai sudah direfund',
      }),
    );

    expect(await screen.findByText('Gagal menandai refund')).toBeInTheDocument();
    expect(screen.queryByText('Pembayaran ditandai sudah direfund')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ORD-20261001-0001' })).toBeInTheDocument();
    expect(mockRefundNeededPayments).toHaveLength(2);
  });

  it('renders the empty state when nothing needs a refund', async () => {
    mockRefundNeededPayments.splice(0, mockRefundNeededPayments.length);
    renderPage();

    expect(await screen.findByText('Tidak ada pembayaran yang perlu direfund')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
