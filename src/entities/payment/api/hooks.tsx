import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';

import { fetchWithCreds, type ApiError } from '@/entities/checkout/api/client';
import {
  getPaymentPollInterval,
  isTerminalPaymentStatus,
  PAYMENT_POLL_SCHEDULE,
} from '@/entities/payment/polling';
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

/**
 * 409 codes on intent creation that end the payment attempt for good, mapped to their message
 * key under `checkout.paymentConflict`. The customer must go back to the cart; retrying is useless.
 */
const PAYMENT_INTENT_CONFLICT_KEYS = {
  RESERVATION_EXPIRED: 'reservationExpired',
  ORDER_NOT_PAYABLE: 'orderNotPayable',
} as const;

export type PaymentIntentConflictKey =
  (typeof PAYMENT_INTENT_CONFLICT_KEYS)[keyof typeof PAYMENT_INTENT_CONFLICT_KEYS];

/** The `checkout.paymentConflict` message key for a terminal 409, or `undefined`. */
export function paymentIntentConflictKey(
  error: ApiError | null | undefined,
): PaymentIntentConflictKey | undefined {
  if (error?.status !== 409) return undefined;
  const code = error.error?.code;
  return code && Object.hasOwn(PAYMENT_INTENT_CONFLICT_KEYS, code)
    ? PAYMENT_INTENT_CONFLICT_KEYS[code as keyof typeof PAYMENT_INTENT_CONFLICT_KEYS]
    : undefined;
}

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
  const t = useTranslations('checkout.paymentToast');
  const tConflict = useTranslations('checkout.paymentConflict');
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
        title: t('progress'),
        description: t('progressDescription'),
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
        title: t('ready'),
        description: t('readyDescription'),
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
            title: t('inProgress'),
            description: t('inProgressDescription'),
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

      const conflictKey = paymentIntentConflictKey(error);
      const conflictMessage = conflictKey ? tConflict(conflictKey) : undefined;

      pushToast({
        id: `payment-intent-error-${variables.orderId}`,
        eventKey: `payment-intent-error-${variables.orderId}`,
        title: t('error'),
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

/**
 * Polls the payment status of an order. Polling backs off over time (see
 * `getPaymentPollInterval`), pauses in background tabs, stops on a terminal status, and gives up
 * after `PAYMENT_POLL_SCHEDULE.maxDurationMs` (`timedOut`). Elapsed time is counted from mount or
 * the last `restart()`; mount the consumer when polling should begin.
 */
export function usePaymentStatusQuery(orderId: string, options: PaymentStatusQueryOptions = {}) {
  const enabled = options.enabled ?? Boolean(orderId);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [timedOut, setTimedOut] = useState(false);

  const query = useQuery<PaymentStatus, ApiError>({
    queryKey: queryKeys.paymentStatus(orderId),
    enabled,
    // A dead session would otherwise trigger a refresh attempt on every poll.
    retry: (failureCount, error) => !isAuthFailure(error) && failureCount < 3,
    refetchInterval: (current) =>
      timedOut || isAuthFailure(current.state.error)
        ? false
        : getPaymentPollInterval(current.state.data?.status, Date.now() - startedAt),
    refetchIntervalInBackground: false,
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

  const status = query.data?.status;
  const isTerminal = isTerminalPaymentStatus(status);

  useEffect(() => {
    if (!enabled || timedOut || isTerminal) {
      return;
    }
    const remaining = Math.max(0, startedAt + PAYMENT_POLL_SCHEDULE.maxDurationMs - Date.now());
    const timer = window.setTimeout(() => setTimedOut(true), remaining);
    return () => window.clearTimeout(timer);
  }, [enabled, isTerminal, startedAt, timedOut]);

  const { refetch } = query;
  const restart = useCallback(() => {
    setStartedAt(Date.now());
    setTimedOut(false);
    return refetch();
  }, [refetch]);

  return { ...query, timedOut: timedOut && !isTerminal, restart };
}
