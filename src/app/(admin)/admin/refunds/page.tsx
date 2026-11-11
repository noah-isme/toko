'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { useAdminErrorMessage } from '@/components/admin/admin-access-ui';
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
import { useAdminRefundNeededPayments, useMarkPaymentRefunded } from '@/entities/admin/hooks';
import type { AdminRefundNeededPayment, AdminRefundOrderStatus } from '@/entities/admin/types';
import { useAdminFormat } from '@/entities/admin/use-admin-format';
import { useToast } from '@/shared/ui/toast';

const PAGE_SIZE = 20;

/** Guards the label lookup against a status a newer backend might add. */
function isKnownOrderStatus(status: string): status is AdminRefundOrderStatus {
  return status === 'pending_payment' || status === 'cancelled';
}

function orderLabel(payment: AdminRefundNeededPayment): string {
  return payment.orderNumber || payment.orderId.slice(0, 8);
}

export default function AdminRefundsPage() {
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<AdminRefundNeededPayment | null>(null);
  const { toast } = useToast();
  const t = useTranslations('admin.refunds');
  const tc = useTranslations('admin.common');
  const tui = useTranslations('admin.ui');
  const adminErrorMessage = useAdminErrorMessage();
  const { currency, date } = useAdminFormat();
  const statusLabel = (status: string) =>
    isKnownOrderStatus(status) ? t(`orderStatus.${status}`) : status;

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
        title: t('markedTitle'),
        description: t('markedDescription', { order: label }),
        variant: 'success',
      });
      setTarget(null);
    } catch (error) {
      toast({
        title: t('markFailed'),
        description: adminErrorMessage(error, tui('errorFallback')),
        variant: 'destructive',
      });
      setTarget(null);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader title={t('title')} description={t('description')} />

      <Card>
        <CardHeader>
          <CardTitle>
            {t('needsRefund')}
            {totalItems > 0 ? (
              <span className="ml-2 text-sm font-normal text-muted-foreground">({totalItems})</span>
            ) : null}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {query.isLoading ? (
            <AdminLoading label={t('loading')} />
          ) : query.isError ? (
            <AdminError error={query.error} onRetry={() => void query.refetch()} />
          ) : payments.length === 0 ? (
            <AdminEmpty message={t('empty')} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('columns.orderNumber')}</TableHead>
                      <TableHead className="text-right">{t('columns.amount')}</TableHead>
                      <TableHead>{t('columns.orderStatus')}</TableHead>
                      <TableHead>{t('columns.paidAt')}</TableHead>
                      <TableHead>{t('columns.email')}</TableHead>
                      <TableHead className="text-right">{tc('actions')}</TableHead>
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
                          {currency(payment.amount)}
                        </TableCell>
                        <TableCell>{statusLabel(payment.orderStatus)}</TableCell>
                        <TableCell>{date(payment.paidAt)}</TableCell>
                        <TableCell>{payment.customerEmail ?? '-'}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={markRefunded.isPending}
                            onClick={() => setTarget(payment)}
                          >
                            {t('markRefunded')}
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
                    {tc('pageOf', { page, total: totalPages })}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                    >
                      {tc('previous')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page >= totalPages}
                      onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                    >
                      {tc('next')}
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
            <DialogTitle>{t('confirmTitle')}</DialogTitle>
            <DialogDescription>
              {t.rich('confirmDescription', {
                order: target ? orderLabel(target) : '',
                amount: target ? currency(target.amount) : '',
                strong: (chunks) => <strong>{chunks}</strong>,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setTarget(null)}
              disabled={markRefunded.isPending}
            >
              {tc('cancel')}
            </Button>
            <Button onClick={() => void handleConfirm()} disabled={markRefunded.isPending}>
              {markRefunded.isPending ? tc('saving') : t('confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
