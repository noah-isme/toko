import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';

import {
  AddressSchema,
  OrderDraftSchema,
  ShippingOptionSchema,
  CheckoutSchema,
  CheckoutResponseSchema,
} from '@/entities/checkout/schemas';
import type {
  Address,
  OrderDraft,
  ShippingOption,
  CheckoutPayload,
  CheckoutResponse,
} from '@/entities/checkout/schemas';
import { apiClient, ApiClientError } from '@/lib/api/apiClient';
import { queryKeys } from '@/lib/api/queryKeys';
import type { ApiResponse } from '@/lib/api/types';
import { normalizeError } from '@/shared/lib/normalizeError';
import { useToast } from '@/shared/ui/toast';
import { useCartStore } from '@/stores/cart-store';

const shippingQuoteInputSchema = z.object({
  cartId: z.string().min(1, 'Cart id is required'),
  address: AddressSchema,
});

// Mirrors POST /checkout/draft, which resolves the address server-side from the
// shopper's address book rather than accepting an inline address, and quotes
// shipping itself from `shippingService` (the draft ignores `shippingCost`).
const orderDraftInputSchema = z.object({
  cartId: z.string().min(1, 'Cart id is required'),
  shippingAddressId: z.string().min(1, 'Shipping address id is required'),
  shippingService: z.string().min(1, 'Shipping service is required'),
  shippingCost: z.number().min(0).optional(),
  paymentMethod: z.string().optional(),
  notes: z.string().optional(),
});

const shippingOptionsResponseSchema = z.array(ShippingOptionSchema);

type ShippingQuoteInput = z.infer<typeof shippingQuoteInputSchema>;
type CreateOrderDraftInput = z.infer<typeof orderDraftInputSchema>;

export const cartQueryKey = queryKeys.cart;

const checkoutDraftStateKey = ['checkout', 'draft'] as const;

type DraftCacheState =
  | { status: 'idle'; data?: OrderDraft | null }
  | { status: 'drafting'; variables: CreateOrderDraftInput };

type DraftMutationContext = {
  previousState?: DraftCacheState;
  toastId?: string;
};

export function useShippingQuoteMutation() {
  return useMutation<ShippingOption[], ApiClientError, ShippingQuoteInput>({
    mutationFn: async (input) => {
      const payload = shippingQuoteInputSchema.parse(input);

      // The package weight is a server setting (`weightGram` is deprecated and
      // ignored), and checkout prices the same `<courier>-<service>` id again on
      // the server, so the quote only needs the destination and the courier.
      const apiPayload = {
        destination: payload.address.city,
        courier: 'jne',
      };

      const response = await apiClient<
        ApiResponse<{ service: string; description: string; cost: number; etd: string }[]>
      >(`/carts/${payload.cartId}/quote/shipping`, {
        method: 'POST',
        body: JSON.stringify(apiPayload),
        requiresAuth: true,
      });

      // Map backend response to client schema using canonical service code for checkout
      return response.data.map((opt: any) => {
        const rawService = opt.service || opt.code || opt.service_code || 'Standard';
        const service = String(rawService).trim() || 'Standard';
        const description = opt.description || opt.name || opt.service_name || 'Shipping Service';
        const cost =
          typeof opt.cost === 'number'
            ? opt.cost
            : typeof opt.price === 'number'
              ? opt.price
              : typeof opt.value === 'number'
                ? opt.value
                : 0;
        const etd = opt.etd || opt.estimated_delivery_time || opt.duration || '2-3 days';
        const serviceCode = service.toLowerCase().replace(/\s+/g, '-');
        const courier = apiPayload.courier;

        return {
          id: `${courier}-${serviceCode}`,
          courier,
          service,
          description,
          cost,
          etd,
        };
      });
    },
  });
}

/** POST /checkout/draft: the server-priced preview (totals and quoted shipping option). */
export async function fetchOrderDraft(input: CreateOrderDraftInput): Promise<OrderDraft> {
  const payload = orderDraftInputSchema.parse(input);
  const response = await apiClient<ApiResponse<OrderDraft>>('/checkout/draft', {
    method: 'POST',
    body: JSON.stringify(payload),
    requiresAuth: true,
  });
  return OrderDraftSchema.parse(response.data);
}

/** Error codes the checkout flow explains to the shopper instead of showing the raw message. */
export const CHECKOUT_ERROR_CODES = {
  SHIPPING_COST_CHANGED: 'shippingCostChanged',
  SHIPPING_UNAVAILABLE: 'shippingUnavailable',
  SHIPPING_SERVICE_INVALID: 'shippingServiceInvalid',
  ORDER_TOTAL_NOT_PAYABLE: 'totalNotPayable',
} as const;

export type CheckoutErrorKey = (typeof CHECKOUT_ERROR_CODES)[keyof typeof CHECKOUT_ERROR_CODES];

/** Catalog key under `checkout.errors` for a known checkout/draft error code, else `null`. */
export function getCheckoutErrorKey(error: unknown): CheckoutErrorKey | null {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (typeof code !== 'string') {
    return null;
  }
  return (CHECKOUT_ERROR_CODES as Record<string, CheckoutErrorKey>)[code] ?? null;
}

export type CheckoutDraftSelection = {
  cartId: string | null;
  shippingAddressId: string | null;
  shippingService: string | null;
  /**
   * Changes whenever the cart's lines or voucher change, so the draft is fetched
   * again for the new cart (the request body itself only carries the cart id).
   */
  cartVersion: string;
};

export function getCheckoutDraftQueryKey(selection: CheckoutDraftSelection) {
  return [
    'checkout',
    'preview',
    selection.cartId,
    selection.shippingAddressId,
    selection.shippingService,
    selection.cartVersion,
  ] as const;
}

/**
 * Server-priced checkout preview for the current selection. Totals shown before
 * "place order" come from here, never from browser arithmetic. Disabled until a
 * cart, address and shipping service are all selected.
 */
export function useCheckoutDraftQuery(selection: CheckoutDraftSelection) {
  const { cartId, shippingAddressId, shippingService } = selection;
  return useQuery<OrderDraft, ApiClientError>({
    queryKey: getCheckoutDraftQueryKey(selection),
    enabled: Boolean(cartId && shippingAddressId && shippingService),
    queryFn: () =>
      fetchOrderDraft({
        cartId: cartId!,
        shippingAddressId: shippingAddressId!,
        shippingService: shippingService!,
      }),
    // The server caches quotes for 15 minutes; refetching on every focus adds
    // nothing but a flicker of the place-order button.
    staleTime: 60_000,
    // 4xx answers (unknown service, empty address city) do not heal on retry.
    retry: (failureCount, error) =>
      failureCount < 1 && !(error instanceof ApiClientError && error.status < 500),
  });
}

export function useCreateOrderDraftMutation() {
  const queryClient = useQueryClient();
  const { toast: pushToast, dismiss } = useToast();
  const t = useTranslations('checkout.toast');

  return useMutation<OrderDraft, ApiClientError, CreateOrderDraftInput, DraftMutationContext>({
    mutationFn: fetchOrderDraft,
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: checkoutDraftStateKey });
      const previousState = queryClient.getQueryData<DraftCacheState>(checkoutDraftStateKey);

      const toastId = pushToast({
        id: 'checkout-draft-progress',
        title: t('draftProgress'),
        description: t('draftProgressDescription'),
        duration: Infinity,
      });

      queryClient.setQueryData<DraftCacheState>(checkoutDraftStateKey, {
        status: 'drafting',
        variables,
      });

      return { previousState, toastId } satisfies DraftMutationContext;
    },
    onSuccess: (draft, _variables, context) => {
      if (context?.toastId) {
        dismiss(context.toastId);
      }

      pushToast({
        id: 'checkout-draft-success',
        title: t('draftSuccess'),
        variant: 'success',
      });

      queryClient.setQueryData<DraftCacheState>(checkoutDraftStateKey, {
        status: 'idle',
        data: draft,
      });

      if (draft.cartId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.cart() });
      }
    },
    onError: (error, _variables, context) => {
      if (context?.toastId) {
        dismiss(context.toastId);
      }

      if (context?.previousState) {
        queryClient.setQueryData(checkoutDraftStateKey, context.previousState);
      } else {
        queryClient.removeQueries({ queryKey: checkoutDraftStateKey, exact: true });
      }

      pushToast({
        id: 'checkout-draft-error',
        title: t('draftError'),
        description: normalizeError(error),
        variant: 'destructive',
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: checkoutDraftStateKey });
    },
  });
}

export type { Address, ShippingOption, OrderDraft, CheckoutPayload, CheckoutResponse };

export function useCheckoutMutation() {
  const queryClient = useQueryClient();
  const { toast: pushToast, dismiss } = useToast();
  const t = useTranslations('checkout.toast');
  const tErrors = useTranslations('checkout.errors');

  return useMutation<CheckoutResponse, ApiClientError, CheckoutPayload>({
    mutationFn: async (input) => {
      const payload = CheckoutSchema.parse(input);
      const response = await apiClient<ApiResponse<CheckoutResponse>>('/checkout', {
        method: 'POST',
        body: JSON.stringify(payload),
        requiresAuth: true,
      });
      return CheckoutResponseSchema.parse(response.data);
    },
    onMutate: () => {
      pushToast({
        id: 'checkout-process',
        title: t('processing'),
        description: t('processingDescription'),
        duration: Infinity,
      });
    },
    onSuccess: (data) => {
      dismiss('checkout-process');

      // Explicitly clear persistent cart state
      useCartStore.getState().clearCart();

      pushToast({
        id: 'checkout-success',
        title: t('success'),
        description: t('successDescription', { orderNumber: data.orderNumber }),
        variant: 'success',
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.cart() });
    },
    onError: (error) => {
      dismiss('checkout-process');
      const errorKey = getCheckoutErrorKey(error);
      pushToast({
        id: 'checkout-error',
        title: t('error'),
        description: errorKey ? tErrors(errorKey) : normalizeError(error),
        variant: 'destructive',
      });
    },
  });
}
