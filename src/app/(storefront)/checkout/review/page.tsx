/** @jsxImportSource react */
'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { Route } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { OrderSummary } from '../_components/OrderSummary';

import { CheckoutStepper } from '@/components/checkout-stepper';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import type { ApiError } from '@/entities/checkout/api/client';
import type { OrderDraft } from '@/entities/checkout/api/hooks';
import { loadOrderDraft } from '@/entities/checkout/utils/draftStorage';
import {
  PAYMENT_INTENT_CONFLICT_MESSAGES,
  useCreatePaymentIntentMutation,
  usePaymentStatusQuery,
} from '@/entities/payment/api/hooks';
import type { PaymentCreateBody, PaymentIntent, PaymentStatus } from '@/entities/payment/schemas';
import { useCartQuery } from '@/lib/api/hooks';
import { queryKeys } from '@/lib/api/queryKeys';
import { paymentApi } from '@/lib/api/services/payment';
import type { PaymentInstructions } from '@/lib/api/services/payment';
import { formatCurrency } from '@/lib/api/utils';
import { cn } from '@/lib/utils';
import { getPayNowRule, normalizeDisabledMessage } from '@/shared/lib/disabledRules';
import { DelayedLoader } from '@/shared/ui/DelayedLoader';
import { DisabledHint } from '@/shared/ui/DisabledHint';
import { GuardedButton } from '@/shared/ui/GuardedButton';
import { useToast } from '@/shared/ui/toast';

const failureStatuses: Array<PaymentStatus['status']> = ['FAILED', 'EXPIRED', 'REFUNDED'];

// Terminal but not a failure: the payment arrived for an order that can no longer be fulfilled.
const REFUND_PENDING_NOTICE =
  'Pembayaran Anda sudah kami terima, tetapi pesanan ini tidak dapat diproses lagi. Dana akan dikembalikan.';

export default function CheckoutReviewPage() {
  return (
    <Suspense fallback={<ReviewPageSkeleton />}>
      <CheckoutReviewContent />
    </Suspense>
  );
}

function CheckoutReviewContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const orderId = searchParams.get('orderId') ?? '';

  const [orderDraft, setOrderDraft] = useState<OrderDraft | null>(null);
  const [paymentIntent, setPaymentIntent] = useState<PaymentIntent | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [failedStatus, setFailedStatus] = useState<PaymentStatus['status'] | null>(null);
  const [paymentConflict, setPaymentConflict] = useState(false);
  const [refundPending, setRefundPending] = useState(false);
  const [watcherActive, setWatcherActive] = useState(false);
  const [manualCheckToken, setManualCheckToken] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [paymentInstructions, setPaymentInstructions] = useState<PaymentInstructions | null>(null);

  const { data: cart } = useCartQuery();
  const queryClient = useQueryClient();
  const createPaymentIntentMutation = useCreatePaymentIntentMutation();
  const { toast: pushToast } = useToast();
  const payNowHintDomId = useId();
  const supportLink = useMemo(
    () => `mailto:support@toko.com?subject=${encodeURIComponent(`Bantuan pembayaran ${orderId}`)}`,
    [orderId],
  );

  useEffect(() => {
    if (!orderId) {
      return;
    }

    const storedDraft = loadOrderDraft(orderId);
    if (storedDraft) {
      // Draft lives in client-only sessionStorage; reading it post-mount avoids
      // a hydration mismatch, so syncing into state here is intentional.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOrderDraft(storedDraft);
    }
  }, [orderId]);

  useEffect(() => {
    if (!orderId) return;
    void paymentApi
      .getInstructions(orderId)
      .then(setPaymentInstructions)
      .catch(() => setPaymentInstructions(null));
  }, [orderId]);

  useEffect(() => {
    if (!paymentIntent?.expiresAt) {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [paymentIntent?.expiresAt]);

  useEffect(() => {
    if (orderId && orderDraft) {
      // Activate the payment-status watcher once the draft (loaded from storage
      // in the effect above) is available; toggling it back off is handled elsewhere.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWatcherActive(true);
    }
  }, [orderDraft, orderId]);

  const totals = useMemo(() => {
    if (orderDraft?.totals) {
      return orderDraft.totals;
    }

    const subtotal = cart?.subtotal?.amount ?? 0;
    const discount = 0;
    const shipping = 0;
    const tax = Math.round((subtotal - discount) * 0.11);
    const total = subtotal - discount + tax + shipping;

    return { subtotal, discount, shipping, tax, total };
  }, [cart?.subtotal?.amount, orderDraft?.totals]);

  const paymentExpiryTime = paymentIntent?.expiresAt
    ? new Date(paymentIntent.expiresAt).getTime()
    : null;
  const countdownLabel = paymentExpiryTime ? formatCountdown(paymentExpiryTime - now) : null;
  const paymentExpired = paymentExpiryTime !== null && paymentExpiryTime - now <= 0;
  const pendingTooLong = paymentExpiryTime !== null && paymentExpiryTime - now < 15 * 60 * 1000;

  const addressLines = useMemo(() => {
    if (!orderDraft?.address) {
      return null;
    }

    const { receiverName, phone, addressLine1, addressLine2, city, province, postalCode, country } =
      orderDraft.address;
    return [
      `${receiverName} • ${phone}`,
      addressLine1 + (addressLine2 ? `, ${addressLine2}` : ''),
      `${city}, ${province} ${postalCode}`,
      country,
    ].filter(Boolean);
  }, [orderDraft?.address]);

  const handlePayNow = useCallback(
    async (override?: PaymentCreateBody) => {
      const payload = override ?? {
        orderId,
        channel: 'snap',
      };

      if (!payload.orderId) {
        return;
      }

      setPaymentError(null);
      setPaymentConflict(false);
      setRefundPending(false);
      setStatusError(null);
      setFailedStatus(null);
      setWatcherActive(false);

      try {
        const result = await createPaymentIntentMutation.mutateAsync(payload);
        setPaymentIntent(result);
      } catch (error) {
        const apiError = error as ApiError;
        const code = apiError?.status === 409 ? apiError.error?.code : undefined;
        if (code === 'IDEMPOTENT_REPLAY') {
          return;
        }
        if (code === 'INTENT_IN_PROGRESS') {
          setPaymentError(
            'Pembayaran untuk pesanan ini sedang diproses. Mohon tunggu beberapa detik, lalu coba lagi.',
          );
          return;
        }
        setPaymentIntent(null);
        const conflictMessage =
          apiError?.status === 409 ? PAYMENT_INTENT_CONFLICT_MESSAGES[apiError.error?.code] : null;
        if (conflictMessage) {
          setPaymentConflict(true);
          setPaymentError(conflictMessage);
          return;
        }
        setPaymentError(
          apiError?.error?.message ?? 'Tidak dapat membuat payment intent. Silakan coba lagi.',
        );
      }
    },
    [createPaymentIntentMutation, orderId],
  );

  useEffect(() => {
    createPaymentIntentMutation.registerRetryHandler((variables) => {
      void handlePayNow(variables);
    });

    return () => {
      createPaymentIntentMutation.registerRetryHandler(undefined);
    };
  }, [createPaymentIntentMutation, handlePayNow]);

  const handleOpenPaymentGateway = useCallback(() => {
    if (!paymentIntent) {
      return;
    }

    const targetUrl = paymentIntent.redirectUrl ?? undefined;

    if (targetUrl) {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    if (process.env.NODE_ENV !== 'production') {
    }

    setPaymentError('URL pembayaran tidak tersedia. Silakan coba lagi.');
  }, [paymentIntent, setPaymentError]);

  const handleStartWatcher = useCallback(() => {
    setStatusError(null);
    setFailedStatus(null);
    setWatcherActive(true);
    setManualCheckToken((prev) => prev + 1);
  }, []);

  const cartId = orderDraft?.cartId ?? cart?.id ?? null;
  const successRoute = useMemo(() => {
    if (!orderId) {
      return '/checkout/success';
    }

    return `/checkout/success?orderId=${encodeURIComponent(orderId)}` as Route;
  }, [orderId]);

  const payNowRule = normalizeDisabledMessage(
    getPayNowRule({
      hasOrderDraft: Boolean(orderDraft),
      hasOrderId: Boolean(orderId),
      isProcessing: createPaymentIntentMutation.isPending,
    }),
  );
  const payNowHintId = payNowRule.disabled ? payNowHintDomId : undefined;

  const handleStatusPaid = useCallback(() => {
    const encodedOrderId = encodeURIComponent(orderId);

    if (cartId) {
      void queryClient.invalidateQueries({ queryKey: ['cart', cartId] });
    }

    void queryClient.invalidateQueries({ queryKey: queryKeys.cart() });
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
    setWatcherActive(false);
    pushToast({
      id: `payment-success-${orderId}`,
      title: 'Pembayaran berhasil',
      variant: 'success',
    });
    router.push(`/checkout/success?orderId=${encodedOrderId}`);
  }, [cartId, orderId, pushToast, queryClient, router]);

  const handleStatusRefundPending = useCallback(() => {
    setWatcherActive(false);
    setRefundPending(true);
  }, []);

  const handleStatusFailed = useCallback(
    (status: PaymentStatus['status']) => {
      setWatcherActive(false);
      setFailedStatus(status);
      setStatusError(`Pembayaran belum berhasil (status: ${status}). Silakan coba lagi.`);
      pushToast({
        id: `payment-failed-${orderId}`,
        title: 'Pembayaran belum berhasil',
        description: `Status pembayaran: ${status}`,
        variant: 'destructive',
      });
    },
    [orderId, pushToast],
  );

  const handleStatusError = useCallback(
    (message: string) => {
      setWatcherActive(false);
      setStatusError(message);
      pushToast({
        id: `payment-status-error-${orderId}`,
        title: 'Gagal memeriksa pembayaran',
        description: message,
        variant: 'destructive',
      });
    },
    [orderId, pushToast],
  );

  if (!orderId) {
    return (
      <EmptyState
        title="Tidak menemukan pesanan"
        description="Kami tidak dapat menemukan orderId pada tautan ini."
        action={{ label: 'Kembali ke keranjang', onClick: () => router.push('/cart') }}
      />
    );
  }

  return (
    <div className="space-y-8 pb-[calc(env(safe-area-inset-bottom)+5rem)]">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold">Review Pesanan</h1>
        <CheckoutStepper current="review" className="mb-4 mt-4" />
        <p className="text-sm text-muted-foreground">
          Pastikan detail pesanan Anda sudah benar sebelum melanjutkan ke pembayaran.
        </p>
        <p className="text-xs text-muted-foreground">Order ID: {orderId}</p>
      </div>
      <div className="grid gap-8 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          {addressLines ? (
            <section className="space-y-2 rounded-lg border p-6">
              <h2 className="text-lg font-semibold">Alamat Pengiriman</h2>
              <div className="space-y-1 text-sm text-muted-foreground">
                {addressLines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            </section>
          ) : null}

          <section className="space-y-4 rounded-lg border p-6">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">Metode Pembayaran</h2>
              <p className="text-sm text-muted-foreground">
                Kami menggunakan Midtrans Snap untuk memproses pembayaran secara aman.
              </p>
            </div>
            <div className="space-y-3">
              <GuardedButton
                type="button"
                size="lg"
                onClick={handlePayNow}
                disabled={payNowRule.disabled}
                isLoading={createPaymentIntentMutation.isPending}
                loadingLabel="Memproses pembayaran…"
                aria-describedby={payNowHintId}
                className="min-h-[44px] px-6"
                onFocus={() => {
                  if (typeof router.prefetch === 'function') {
                    void router.prefetch(successRoute);
                  }
                }}
                onMouseEnter={() => {
                  if (typeof router.prefetch === 'function') {
                    void router.prefetch(successRoute);
                  }
                }}
              >
                Bayar Sekarang
              </GuardedButton>
              <div className="flex justify-start">
                <DelayedLoader
                  active={createPaymentIntentMutation.isPending}
                  label="Menghubungi penyedia pembayaran…"
                  className="text-xs text-muted-foreground"
                />
              </div>
              {payNowRule.disabled && payNowRule.message ? (
                <DisabledHint id={payNowHintId} message={payNowRule.message} />
              ) : null}
              {paymentIntent?.redirectUrl || paymentIntent?.token ? (
                <div className="flex flex-wrap gap-2">
                  {paymentIntent?.redirectUrl ? (
                    <Button asChild variant="secondary" size="sm">
                      <a href={paymentIntent.redirectUrl} target="_blank" rel="noopener noreferrer">
                        Lanjut ke Pembayaran
                      </a>
                    </Button>
                  ) : null}
                  {paymentIntent?.token ? (
                    <Button type="button" size="sm" onClick={handleOpenPaymentGateway}>
                      Buka Pembayaran
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleStartWatcher}
                    disabled={watcherActive}
                  >
                    Saya Sudah Membayar
                  </Button>
                </div>
              ) : null}
              {paymentIntent?.expiresAt ? (
                <p className="text-xs text-muted-foreground">
                  Selesaikan pembayaran sebelum{' '}
                  {new Date(paymentIntent.expiresAt).toLocaleString('id-ID')}.
                </p>
              ) : null}
              {countdownLabel ? (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  {paymentExpired ? (
                    <p>Waktu pembayaran telah berakhir. Silakan buat ulang pembayaran.</p>
                  ) : (
                    <p>
                      Sisa waktu pembayaran: <span className="font-semibold">{countdownLabel}</span>
                    </p>
                  )}
                  <p className="mt-1 text-[11px] text-amber-800">
                    Pastikan Anda menyelesaikan pembayaran sebelum batas waktu.
                  </p>
                  {pendingTooLong ? (
                    <p className="mt-2">
                      <a href={supportLink} className="font-medium underline">
                        Hubungi CS
                      </a>
                    </p>
                  ) : null}
                </div>
              ) : null}
              {paymentIntent?.token ? (
                <p className="text-xs text-muted-foreground">
                  Token pembayaran: <span className="font-mono">{paymentIntent.token}</span>
                </p>
              ) : null}
            </div>
            {paymentError ? (
              <div
                className="rounded border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
                role="alert"
              >
                <p>{paymentError}</p>
                {paymentConflict ? (
                  <p className="mt-2">
                    <Link href="/cart" className="font-medium underline">
                      Kembali ke keranjang
                    </Link>
                  </p>
                ) : null}
              </div>
            ) : null}
            {refundPending ? (
              <div
                className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                role="status"
              >
                {REFUND_PENDING_NOTICE}
              </div>
            ) : null}
          </section>

          {statusError ? (
            <div
              className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
              role="alert"
            >
              <p>{statusError}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStatusError(null);
                    setFailedStatus(null);
                    setWatcherActive(false);
                  }}
                >
                  Coba Lagi
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <Link
                    href={`/checkout/failed?orderId=${encodeURIComponent(orderId)}${
                      failedStatus ? `&status=${failedStatus}` : ''
                    }`}
                  >
                    Lihat Detail
                  </Link>
                </Button>
              </div>
            </div>
          ) : null}

          {paymentInstructions ? (
            <PaymentInstructionsPanel orderId={orderId} instructions={paymentInstructions} />
          ) : null}

          <PaymentStatusWatcher
            orderId={orderId}
            active={watcherActive}
            manualCheckToken={manualCheckToken}
            onPaid={handleStatusPaid}
            onFailed={handleStatusFailed}
            onRefundPending={handleStatusRefundPending}
            onError={handleStatusError}
          />
        </div>
        <aside id="checkout-review-summary" className="hidden lg:sticky lg:top-24 lg:block">
          <OrderSummary totals={totals} />
        </aside>
      </div>
      <div className="lg:hidden">
        <div className="sticky bottom-0 z-40 -mx-4 flex items-center justify-between gap-4 border-t border-border/70 bg-background/95 px-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-4 shadow-[0_-12px_32px_rgba(15,23,42,0.12)] backdrop-blur">
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">Total pembayaran</p>
            <p className="text-lg font-semibold">{formatCurrency(totals.total)}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              const target = document.getElementById('checkout-review-summary');
              target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            className="prm:no-anim inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground shadow-sm transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Lihat rincian
          </button>
        </div>
      </div>
    </div>
  );
}

function PaymentInstructionsPanel({
  orderId,
  instructions,
}: {
  orderId: string;
  instructions: PaymentInstructions;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bankNumber = instructions.bank?.accountNumber;
  const copyBank = async () => {
    if (bankNumber) await navigator.clipboard.writeText(bankNumber);
  };
  const upload = async () => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      await paymentApi.uploadProof(orderId, file);
      setUploaded(true);
    } catch {
      setError('Bukti pembayaran gagal diunggah.');
    } finally {
      setUploading(false);
    }
  };
  return (
    <section className="space-y-4 rounded-lg border bg-card p-6">
      <div>
        <h2 className="text-lg font-semibold">Instruksi pembayaran</h2>
        <p className="text-sm text-muted-foreground">
          {instructions.provider || 'Penyedia pembayaran'}
          {instructions.channel ? ` • ${instructions.channel}` : ''}
        </p>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        {instructions.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {bankNumber ? (
        <div className="rounded-md border bg-muted/30 p-4 text-sm">
          <p className="font-medium">Transfer bank</p>
          <p>
            {instructions.bank?.name || 'Bank'} • {instructions.bank?.accountName || 'Toko'}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-mono font-semibold">{bankNumber}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void copyBank()}>
              Salin
            </Button>
          </div>
        </div>
      ) : null}
      {instructions.qrUrl ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">QR pembayaran</p>
          <Image
            src={instructions.qrUrl}
            alt="QR pembayaran"
            width={160}
            height={160}
            className="rounded border object-contain"
          />
        </div>
      ) : null}
      <div className="space-y-2">
        <label className="text-sm font-medium" htmlFor="payment-proof">
          Bukti pembayaran (opsional)
        </label>
        <input
          id="payment-proof"
          type="file"
          accept="image/*,.pdf"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="block w-full text-sm"
        />
        <Button
          type="button"
          variant="outline"
          disabled={!file || uploading || uploaded}
          onClick={() => void upload()}
        >
          {uploaded ? 'Bukti terkirim' : uploading ? 'Mengunggah...' : 'Unggah bukti'}
        </Button>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </section>
  );
}

function ReviewPageSkeleton() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className={cn('h-6 w-40 rounded bg-muted animate-pulse', 'prm:no-anim')} />
        <div className={cn('h-4 w-64 rounded bg-muted animate-pulse', 'prm:no-anim')} />
      </div>
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-4">
          <div className={cn('h-40 rounded-lg border bg-muted animate-pulse', 'prm:no-anim')} />
          <div className={cn('h-40 rounded-lg border bg-muted animate-pulse', 'prm:no-anim')} />
        </div>
        <div className={cn('h-40 rounded-lg border bg-muted animate-pulse', 'prm:no-anim')} />
      </div>
    </div>
  );
}

function formatCountdown(ms: number) {
  const safeMs = Math.max(0, ms);
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
}

interface PaymentStatusWatcherProps {
  orderId: string;
  active: boolean;
  manualCheckToken: number;
  onPaid: () => void;
  onFailed: (status: PaymentStatus['status']) => void;
  onRefundPending: () => void;
  onError: (message: string) => void;
}

function PaymentStatusWatcher({
  orderId,
  active,
  manualCheckToken,
  onPaid,
  onFailed,
  onRefundPending,
  onError,
}: PaymentStatusWatcherProps) {
  const statusQuery = usePaymentStatusQuery(orderId, { enabled: active && Boolean(orderId) });
  const initialCheckTokenRef = useRef(manualCheckToken);

  useEffect(() => {
    if (active) {
      initialCheckTokenRef.current = manualCheckToken;
    }
  }, [active, manualCheckToken]);

  useEffect(() => {
    if (!active) {
      return;
    }

    if (statusQuery.data?.status === 'PAID') {
      onPaid();
      return;
    }

    if (statusQuery.data?.status === 'REFUND_PENDING') {
      onRefundPending();
      return;
    }

    if (statusQuery.data && failureStatuses.includes(statusQuery.data.status)) {
      onFailed(statusQuery.data.status);
    }
  }, [active, onFailed, onPaid, onRefundPending, statusQuery.data]);

  useEffect(() => {
    if (!active) {
      return;
    }

    if (statusQuery.isError) {
      onError('Tidak dapat memeriksa status pembayaran. Silakan coba lagi.');
    }
  }, [active, onError, statusQuery.isError]);

  useEffect(() => {
    if (!active) {
      return;
    }
    if (manualCheckToken > initialCheckTokenRef.current) {
      void statusQuery.refetch();
    }
  }, [manualCheckToken, active, statusQuery]);

  if (!active) {
    return null;
  }

  return (
    <div className="space-y-2 rounded-lg border border-dashed p-4" role="status" aria-live="polite">
      <p className="font-medium">Memeriksa status pembayaran...</p>
      {statusQuery.isFetching ? (
        <p className="text-sm text-muted-foreground">Menghubungi penyedia pembayaran.</p>
      ) : null}
      {statusQuery.data ? (
        <p className="text-sm text-muted-foreground">
          Status saat ini:{' '}
          <span className="font-semibold text-foreground">{statusQuery.data.status}</span>
        </p>
      ) : null}
    </div>
  );
}
