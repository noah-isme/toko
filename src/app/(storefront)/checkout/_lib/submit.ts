import type { Route } from 'next';
import type { useRouter } from 'next/navigation';

import { clearCheckoutStepDraft } from './session';

import type { CheckoutPayload, CheckoutResponse, OrderDraft } from '@/entities/checkout/api/hooks';
import { saveOrderDraft } from '@/entities/checkout/utils/draftStorage';
import type { PaymentMethod } from '@/lib/api/types';

type CheckoutRouter = Pick<ReturnType<typeof useRouter>, 'push' | 'replace'>;

export function getReviewRoute(orderId: string): Route {
  return `/checkout/review?orderId=${encodeURIComponent(orderId)}` as Route;
}

/**
 * Places the order, stores the server draft for the review page, clears the step draft and
 * redirects (payment gateway URL, or the review page). `shippingCost` is the cost the server
 * quoted in `draft`, sent only as an assertion: if the rate changed since, the API refuses with
 * 409 `SHIPPING_COST_CHANGED` and nothing is ordered. Returns the error so the page can react to
 * its code (re-quote, retry); a 401 sends the user to `/login`.
 */
export async function submitCheckout({
  mutateAsync,
  router,
  addressId,
  draft,
  paymentMethod,
  notes,
  checkoutDraftKey,
}: {
  mutateAsync: (payload: CheckoutPayload) => Promise<CheckoutResponse>;
  router: CheckoutRouter;
  addressId: string;
  draft: OrderDraft;
  paymentMethod: PaymentMethod;
  notes: string;
  checkoutDraftKey: string | null;
}): Promise<unknown> {
  try {
    const result = await mutateAsync({
      cartId: draft.cartId,
      shippingAddressId: addressId,
      shippingService: draft.shippingOption.id,
      shippingCost: draft.shippingOption.cost,
      paymentMethod,
      notes: notes.trim() || undefined,
    });

    saveOrderDraft(result.orderId, { ...draft, paymentMethod });
    clearCheckoutStepDraft(checkoutDraftKey);

    if (result.paymentUrl) {
      window.location.href = result.paymentUrl;
    } else {
      router.replace(getReviewRoute(result.orderId));
    }
    return null;
  } catch (error: any) {
    // The toast and inline message come from the mutation state.
    console.error('Checkout error', error);
    if (error?.status === 401 || error?.code === 'UNAUTHORIZED') {
      router.push('/login');
    }
    return error;
  }
}
