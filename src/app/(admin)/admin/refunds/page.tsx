'use client';

import Link from 'next/link';
import { useState } from 'react';

import { AdminEmpty, AdminError, AdminLoading, AdminPageHeader } from '@/components/admin/admin-ui';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAdminRefundNeededPayments, useMarkPaymentRefunded } from '@/lib/api/hooks.admin';
import {
  formatCurrency,
  formatDate,
  type AdminRefundNeededPayment,
} from '@/lib/api/services/admin';
import { useToast } from '@/shared/ui/toast';

const PAGE_SIZE = 20;

const ORDER_STATUS_LABELS: Record<string, string> = {
  pending_payment: 'Menunggu Pembayaran',
  cancelled: 'Dibatalkan',
};

function orderLabel(payment: AdminRefundNeededPayment): string {
  return payment.orderNumber || payment.orderId.slice(0, 8);
}

export default function AdminRefundsPage() {
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<AdminRefundNeededPayment | null>(null);
  const { toast } = useToast();

  const query = useAdminRefundNeededPayments({ page, limit: PAGE_SIZE });
  const markRefunded = useMarkPaymentRefunded();

  const payments = query.data?.data ?? [];
  const totalItems = query.data?.pagination.totalItems ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));

  const handleConfirm = async () => {
    if (!target) return;
    const label = orderLabel(target);
    try {
      await markRefunded.mutateAsync(target.id);
      toast({
        title: 'Pembayaran ditandai sudah direfund',
        description: `Pesanan ${label}`,
        variant: 'success',
      });
      setTarget(null);
    } catch (error) {
      toast({
        title: 'Gagal menandai refund',
        description: error instanceof Error ? error.message : 'Terjadi kesalahan.',
        variant: 'destructive',
      });
      setTarget(null);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Refunds"
        description="Pembayaran yang diterima untuk pesanan yang tidak bisa diproses. Refund dilakukan manual di penyedia pembayaran, lalu tandai di sini."
      />

      <Card>
        <CardHeader>
          <CardTitle>
            Perlu direfund
            {totalItems > 0 ? (
              <span className="ml-2 text-sm font-normal text-muted-foreground">({totalItems})</span>
            ) : null}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {query.isLoading ? (
            <AdminLoading label="Memuat pembayaran..." />
          ) : query.isError ? (
            <AdminError error={query.error} onRetry={() => void query.refetch()} />
          ) : payments.length === 0 ? (
            <AdminEmpty message="Tidak ada pembayaran yang perlu direfund" />
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Nomor Pesanan</TableHead>
                      <TableHead className="text-right">Jumlah</TableHead>
                      <TableHead>Status Pesanan</TableHead>
                      <TableHead>Dibayar pada</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead className="text-right">Aksi</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payments.map((payment) => (
                      <TableRow key={payment.id}>
                        <TableCell className="font-mono font-medium">
                          <Link
                            href={
                              `/admin/orders?search=${encodeURIComponent(
                                payment.orderNumber ?? payment.orderId,
                              )}` as Parameters<typeof Link>[0]['href']
                            }
                            className="underline-offset-4 hover:underline"
                          >
                            {orderLabel(payment)}
                          </Link>
                          <p className="font-sans text-xs font-normal text-muted-foreground">
                            {payment.provider}
                          </p>
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {formatCurrency(payment.amount)}
                        </TableCell>
                        <TableCell>
                          {ORDER_STATUS_LABELS[payment.orderStatus] ?? payment.orderStatus}
                        </TableCell>
                        <TableCell>{formatDate(payment.paidAt)}</TableCell>
                        <TableCell>{payment.customerEmail ?? '-'}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={markRefunded.isPending}
                            onClick={() => setTarget(payment)}
                          >
                            Tandai sudah direfund
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {totalPages > 1 ? (
                <div className="mt-4 flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    Halaman {page} dari {totalPages}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                    >
                      Sebelumnya
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page >= totalPages}
                      onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                    >
                      Berikutnya
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={target !== null}
        onOpenChange={(open) => !open && !markRefunded.isPending && setTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Tandai sudah direfund?</DialogTitle>
            <DialogDescription>
              Pesanan <strong>{target ? orderLabel(target) : ''}</strong> sebesar{' '}
              <strong>{target ? formatCurrency(target.amount) : ''}</strong>. Tindakan ini tidak
              mengirim refund ke penyedia pembayaran; pastikan dana sudah dikembalikan secara
              manual.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setTarget(null)}
              disabled={markRefunded.isPending}
            >
              Batal
            </Button>
            <Button onClick={() => void handleConfirm()} disabled={markRefunded.isPending}>
              {markRefunded.isPending ? 'Menyimpan...' : 'Ya, tandai sudah direfund'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
