import { HttpResponse, http } from 'msw';
import { z } from 'zod';

import {
  buildMockDraft,
  isMockCheckoutError,
  priceMockCheckout,
  validateMockCheckoutBody,
  type MockCheckoutBody,
} from './checkoutPricing';
import { findMockAddress } from './handlers/addressHandlers';
import { apiPath } from './utils';

import { OrderDraftSchema } from '@/entities/checkout/schemas';

const shippingQuoteRequestSchema = z.object({
  destination: z.string().min(1),
  courier: z.string().min(1),
  // Deprecated and ignored by the API (the server uses its configured weight).
  weightGram: z.number().positive().optional(),
});

const shippingRates = [
  {
    service: 'REG',
    description: 'Regular Service',
    cost: 15000,
    etd: '2-3 days',
    note: '',
  },
  {
    service: 'YES',
    description: 'Yakin Esok Sampai',
    cost: 35000,
    etd: '1 day',
    note: '',
  },
  {
    service: 'OKE',
    description: 'Ongkos Kirim Ekonomis',
    cost: 10000,
    etd: '4-5 days',
    note: '',
  },
];

function getCartTotals() {
  const globalScope = globalThis as {
    __tokoCartMock?: {
      subtotal?: { amount: number };
      discount?: { amount: number } | number;
    };
  };
  const cart = globalScope.__tokoCartMock;

  const subtotal =
    typeof cart?.subtotal === 'object' && typeof cart.subtotal.amount === 'number'
      ? cart.subtotal.amount
      : 200000;
  const discountValue =
    typeof cart?.discount === 'number'
      ? cart.discount
      : typeof (cart?.discount as { amount?: number } | undefined)?.amount === 'number'
        ? ((cart?.discount as { amount?: number }).amount ?? 0)
        : 0;

  return {
    subtotal,
    discount: discountValue,
  };
}

export const checkoutHandlers = [
  http.post(apiPath('/carts/:cartId/quote/shipping'), async ({ request }) => {
    const payload = await request.json();
    const parsed = shippingQuoteRequestSchema.safeParse(payload);

    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'INVALID_SHIPPING_QUOTE',
            message: 'Shipping quote payload is invalid',
          },
        },
        { status: 400 },
      );
    }

    return HttpResponse.json({ data: shippingRates });
  }),
  // POST /checkout prices shipping from `shippingService` like the API: the client's
  // `shippingCost` is only an assertion, and a mismatch is 409 SHIPPING_COST_CHANGED.
  http.post(apiPath('/checkout'), async ({ request }) => {
    const body = (await request.json().catch(() => null)) as MockCheckoutBody | null;
    const invalid = validateMockCheckoutBody(body);
    if (invalid) {
      return HttpResponse.json({ error: invalid.error }, { status: invalid.status });
    }

    const { subtotal, discount } = getCartTotals();
    const priced = priceMockCheckout({ rates: shippingRates, body: body!, subtotal, discount });
    if (isMockCheckoutError(priced)) {
      return HttpResponse.json({ error: priced.error }, { status: priced.status });
    }

    const orderId = `order-${Date.now()}`;
    const orderNumber = `ORD-${Date.now()}`;

    return HttpResponse.json(
      {
        data: {
          orderId,
          orderNumber,
          status: 'pending_payment',
          total: priced.totals.total,
          currency: 'IDR',
          paymentMethod: body!.paymentMethod,
          // As the API does when no payment provider is configured.
          paymentUrl: '',
          paymentExpiry: null,
        },
      },
      { status: 201 },
    );
  }),
  // POST /checkout/draft takes the checkout request and answers 201 `{ data: DraftOutput }`.
  http.post(apiPath('/checkout/draft'), async ({ request }) => {
    const body = (await request.json().catch(() => null)) as MockCheckoutBody | null;
    const invalid = validateMockCheckoutBody(body);
    if (invalid) {
      return HttpResponse.json({ error: invalid.error }, { status: invalid.status });
    }

    const scenario = request.headers.get('x-mock-scenario');
    if (scenario === 'draft-error' || body!.notes === 'force-error') {
      return HttpResponse.json(
        {
          error: {
            code: 'DRAFT_CREATION_FAILED',
            message: 'Unable to create draft order at this time',
          },
        },
        { status: 500 },
      );
    }

    const { subtotal, discount } = getCartTotals();
    const result = buildMockDraft({
      rates: shippingRates,
      body: body!,
      address: findMockAddress(body!.shippingAddressId) ?? {},
      subtotal,
      discount,
    });
    if (isMockCheckoutError(result)) {
      return HttpResponse.json({ error: result.error }, { status: result.status });
    }

    return HttpResponse.json({ data: OrderDraftSchema.parse(result.draft) }, { status: 201 });
  }),
];
