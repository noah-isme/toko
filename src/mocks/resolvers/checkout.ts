import {
  buildMockDraft,
  isMockCheckoutError,
  priceMockCheckout,
  validateMockCheckoutBody,
} from '../checkoutPricing';
import { addresses, shippingRates } from '../fixtures';

import { cartTotal } from './cart';
import { appliedVoucher, voucherDiscount } from './promo';
import { paidOrders } from './session';
import type { MockResolver } from './types';

const ORDER_ID = 'order-success-id';

/** Subtotal and voucher discount of the session's cart, as the cart endpoint reports them. */
function sessionCartPricing(sessionId: string) {
  const subtotal = cartTotal();
  return { subtotal, discount: voucherDiscount(appliedVoucher(sessionId), subtotal) };
}

/**
 * Shipping quote, checkout and checkout draft. Like the API, shipping is priced from
 * `shippingService` against the quote fixture; a client `shippingCost` that differs
 * is 409 `SHIPPING_COST_CHANGED`, and the draft returns the real `DraftOutput`.
 */
export const resolveCheckout: MockResolver = ({ path, method, body, sessionId }) => {
  if (path.includes('quote/shipping') && method === 'POST') {
    return { data: shippingRates };
  }
  if (path === 'checkout' && method === 'POST') {
    const invalid = validateMockCheckoutBody(body);
    if (invalid) return invalid;
    const priced = priceMockCheckout({
      rates: shippingRates,
      body,
      ...sessionCartPricing(sessionId),
    });
    if (isMockCheckoutError(priced)) return priced;
    // A fresh order starts unpaid again.
    paidOrders(sessionId).delete(ORDER_ID);
    return {
      status: 201,
      data: {
        orderId: ORDER_ID,
        orderNumber: 'ORD-SUCCESS-NUM',
        status: 'pending_payment',
        total: priced.totals.total,
        currency: 'IDR',
        paymentMethod: body?.paymentMethod || 'bank_transfer',
        // The API answers 201 with an empty URL and a null expiry when no provider is configured.
        paymentUrl: '',
        paymentExpiry: null,
      },
    };
  }
  if (path === 'checkout/draft' && method === 'POST') {
    const invalid = validateMockCheckoutBody(body);
    if (invalid) return invalid;
    // Addresses created in the mock are not persisted, so an unknown id falls back to
    // the default address rather than the API's 400.
    const address =
      addresses.find((candidate) => candidate.id === body.shippingAddressId) ??
      addresses.find((candidate) => candidate.isDefault) ??
      addresses[0] ??
      {};
    const result = buildMockDraft({
      rates: shippingRates,
      body,
      address,
      ...sessionCartPricing(sessionId),
    });
    if (isMockCheckoutError(result)) return result;
    return { status: 201, data: result.draft };
  }
  return undefined;
};
