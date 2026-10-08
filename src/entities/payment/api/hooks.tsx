import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef } from 'react';
import { z } from 'zod';

import { fetchWithCreds, type ApiError } from '@/entities/checkout/api/client';
import {
  PaymentCreateBodySchema,
  PaymentIntentSchema,
  PaymentStatusSchema,
  type PaymentCreateBody,
  type PaymentIntent,
  type PaymentStatus,
} from '@/entities/payment/schemas';
import { queryKeys } from '@/lib/api/queryKeys';
import { normalizeError } from '@/shared/lib/normalizeError';
import { useToast } from '@/shared/ui/toast';
import { RetryToastAction } from '@/shared/ui/toast/RetryToastAction';

const paymentStatusInputSchema = z.string().min(1, 'Order id is required');

const PaymentIntentResponseSchema = z.object({
  data: PaymentIntentSchema,
});

const PaymentStatusResponseSchema = z.object({
  data: PaymentStatusSchema,
});

export const PAYMENT_INTENT_CONFLICT_MESSAGES: Record<string, string> = {
  RESERVATION_EXPIRED:
    'Stok untuk pesanan ini sudah tidak dipesan. Silakan pesan ulang dari keranjang.',
  ORDER_NOT_PAYABLE: 'Pesanan ini tidak dapat dibayar lagi.',
};

// 409s that mean "an intent for this order is already being or has been created":
// the user must not see a failure, and a good intent may already be cached.
export const SILENT_INTENT_CODES = ['IDEMPOTENT_REPLAY', 'INTENT_IN_PROGRESS'];

function newAttemptId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  // Non-secure contexts (e.g. http:// LAN testing) expose no randomUUID.
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const isAuthFailure = (error: ApiError | null | undefined) =>
  error?.status === 401 || error?.status === 403;

const paymentIntentStateKey = ['payment', 'intent'] as const;

type PaymentIntentCacheState =
  | { status: 'idle'; data?: PaymentIntent | null }
  | { status: 'processing'; variables: PaymentCreateBody };

type PaymentIntentMutationContext = {
  previousState?: PaymentIntentCacheState;
  toastId?: string;
};

type RetryHandler = ((variables: PaymentCreateBody) => void) | undefined;

export function useCreatePaymentIntentMutation() {
  const queryClient = useQueryClient();
  const { toast: pushToast, dismiss } = useToast();
  const retryHandlerRef = useRef<RetryHandler>(undefined);
  const attemptKeys = useRef(new Map<string, string>());

  const registerRetryHandler = useCallback((handler?: (variables: PaymentCreateBody) => void) => {
    retryHandlerRef.current = handler;
  }, []);

  const mutation = useMutation<
    PaymentIntent,
    ApiError,
    PaymentCreateBody,
    PaymentIntentMutationContext
  >({
    mutationFn: async (input) => {
      const payload = PaymentCreateBodySchema.parse(input);
      let key = attemptKeys.current.get(payload.orderId);
      if (!key) {
        key = `payment-intent:${payload.orderId}:${newAttemptId()}`;
        attemptKeys.current.set(payload.orderId, key);
      }
      const response = await fetchWithCreds('/payments/intent', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: payload,
        schema: PaymentIntentResponseSchema,
      });
      return response.data;
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: paymentIntentStateKey });
      const previousState =
        queryClient.getQueryData<PaymentIntentCacheState>(paymentIntentStateKey);

      const toastId = pushToast({
        id: `payment-intent-progress-${variables.orderId}`,
        eventKey: `payment-intent-progress-${variables.orderId}`,
        title: 'Memproses pembayaran…',
        description: 'Menghubungkan ke penyedia pembayaran.',
        duration: Infinity,
      });

      queryClient.setQueryData<PaymentIntentCacheState>(paymentIntentStateKey, {
        status: 'processing',
        variables,
      });

      return { previousState, toastId } satisfies PaymentIntentMutationContext;
    },
    onSuccess: (data, variables, context) => {
      if (context?.toastId) {
        dismiss(context.toastId);
      }

      queryClient.setQueryData<PaymentIntentCacheState>(paymentIntentStateKey, {
        status: 'idle',
        data,
      });

      pushToast({
        id: `payment-intent-success-${variables.orderId}`,
        eventKey: `payment-intent-success-${variables.orderId}`,
        title: 'Pembayaran siap dilanjutkan',
        description: 'Buka halaman pembayaran untuk menyelesaikan transaksi.',
        variant: 'success',
      });
    },
    onError: (error, variables, context) => {
      const code = error?.status === 409 ? error.error?.code : undefined;
      if (code && SILENT_INTENT_CODES.includes(code)) {
        // Keep any cached intent: another request may have produced a good one.
        // Only undo our own 'processing' marker.
        const current = queryClient.getQueryData<PaymentIntentCacheState>(paymentIntentStateKey);
        if (current?.status === 'processing' && context?.previousState) {
          queryClient.setQueryData(paymentIntentStateKey, context.previousState);
        }
        if (code === 'INTENT_IN_PROGRESS') {
          // Same id as the processing toast: replaces it and carries a finite duration.
          pushToast({
            id: context?.toastId ?? `payment-intent-progress-${variables.orderId}`,
            eventKey: `payment-intent-progress-${variables.orderId}`,
            title: 'Pembayaran sedang diproses',
            description:
              'Pembayaran untuk pesanan ini sedang diproses. Mohon tunggu beberapa detik.',
          });
        } else if (context?.toastId) {
          // The first request's onSuccess/onError dismisses this id only if it is still in
          // flight; if it already settled, nothing else would clear our Infinity toast.
          dismiss(context.toastId);
        }
        return;
      }

      if (context?.toastId) {
        dismiss(context.toastId);
      }

      if (context?.previousState) {
        queryClient.setQueryData(paymentIntentStateKey, context.previousState);
      } else {
        queryClient.removeQueries({ queryKey: paymentIntentStateKey, exact: true });
      }

      const conflictMessage =
        error?.status === 409 ? PAYMENT_INTENT_CONFLICT_MESSAGES[error.error?.code] : undefined;

      pushToast({
        id: `payment-intent-error-${variables.orderId}`,
        eventKey: `payment-intent-error-${variables.orderId}`,
        title: 'Gagal membuat pembayaran',
        description: conflictMessage ?? normalizeError(error),
        variant: 'destructive',
        action:
          !conflictMessage && retryHandlerRef.current && variables ? (
            <RetryToastAction
              onRetry={() => {
                retryHandlerRef.current?.(variables);
              }}
              errorEventKey={`payment-intent-retry-error-${variables.orderId}`}
            />
          ) : undefined,
      });
    },
    onSettled: (_data, _error, variables) => {
      attemptKeys.current.delete(variables.orderId);
      void queryClient.invalidateQueries({ queryKey: paymentIntentStateKey });
    },
  });

  return useMemo(
    () => ({
      ...mutation,
      registerRetryHandler,
    }),
    [mutation, registerRetryHandler],
  );
}

type PaymentStatusQueryOptions = {
  enabled?: boolean;
};

export function usePaymentStatusQuery(orderId: string, options: PaymentStatusQueryOptions = {}) {
  const enabled = options.enabled ?? Boolean(orderId);

  return useQuery<PaymentStatus, ApiError>({
    queryKey: queryKeys.paymentStatus(orderId),
    enabled,
    // A dead session would otherwise trigger a refresh attempt on every poll.
    retry: (failureCount, error) => !isAuthFailure(error) && failureCount < 3,
    refetchInterval: (query) => (isAuthFailure(query.state.error) ? false : 4000),
    queryFn: async () => {
      const validatedOrderId = paymentStatusInputSchema.parse(orderId);
      const response = await fetchWithCreds(
        `/payments/${encodeURIComponent(validatedOrderId)}/status`,
        {
          schema: PaymentStatusResponseSchema,
        },
      );
      return response.data;
    },
  });
}
