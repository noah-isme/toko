/**
 * Server-side checkout pricing as `toko-api` does it, shared by the MSW handlers
 * and the built-in mock route so both price checkout the same way the API does:
 *
 * - shipping is resolved from `shippingService` (`<courier>-<service>`, e.g. `jne-reg`)
 *   against the quote fixture, never taken from the client's `shippingCost`;
 * - `pricing.Compute`: tax is `floor((subtotal - discount) * TAX_BPS / 10000)`,
 *   total is `taxable + tax + shipping`;
 * - error codes and statuses match `openapi.yaml` (`SHIPPING_SERVICE_INVALID` 400,
 *   `SHIPPING_COST_CHANGED` 409 with `details {expected, actual}`,
 *   `ORDER_TOTAL_NOT_PAYABLE` 409 with `details {total}`).
 */

/** `PRICING_TAX_RATE_BPS` default in toko-api. */
export const MOCK_TAX_BPS = 1100;

/** `SHIPPING_COURIERS` default in toko-api. */
export const MOCK_SHIPPING_COURIERS = ['jne'];

export type MockShippingRate = { service: string; cost: number; etd: string };

export type MockResolvedRate = { courier: string; service: string; etd: string; cost: number };

export type MockCheckoutError = {
  status: number;
  error: { code: string; message: string; details?: Record<string, unknown> };
};

/** Normalises a service the way the storefront builds ids: trim, lower-case, spaces to `-`. */
function normalizeService(service: string): string {
  return service.trim().toLowerCase().replace(/\s+/g, '-');
}

/** Resolves `jne-reg` against `rates`, or returns the API's 400 `SHIPPING_SERVICE_INVALID`. */
export function resolveMockShippingRate(
  rates: ReadonlyArray<MockShippingRate>,
  shippingService: unknown,
): MockResolvedRate | MockCheckoutError {
  const id = typeof shippingService === 'string' ? shippingService.trim() : '';
  const hyphen = id.indexOf('-');
  const courier = hyphen > 0 ? id.slice(0, hyphen).toLowerCase() : '';
  const service = hyphen > 0 ? normalizeService(id.slice(hyphen + 1)) : '';
  const rate =
    courier && MOCK_SHIPPING_COURIERS.includes(courier)
      ? rates.find((candidate) => normalizeService(candidate.service) === service)
      : undefined;
  if (!rate) {
    return {
      status: 400,
      error: {
        code: 'SHIPPING_SERVICE_INVALID',
        message: 'unknown shipping service',
        details: { shippingService: id },
      },
    };
  }
  return { courier, service: rate.service, etd: rate.etd, cost: Math.max(0, rate.cost) };
}

export function isMockCheckoutError(value: unknown): value is MockCheckoutError {
  return typeof value === 'object' && value !== null && 'error' in value && 'status' in value;
}

/** `pricing.Compute` from toko-api. */
export function computeMockTotals({
  subtotal,
  discount,
  shipping,
}: {
  subtotal: number;
  discount: number;
  shipping: number;
}) {
  const appliedDiscount = Math.min(Math.max(0, discount), subtotal);
  const taxable = Math.max(0, subtotal - appliedDiscount);
  const tax = Math.floor((taxable * MOCK_TAX_BPS) / 10000);
  return {
    subtotal,
    discount: appliedDiscount,
    tax,
    shipping,
    total: taxable + tax + shipping,
  };
}

export type MockCheckoutBody = {
  cartId?: unknown;
  shippingAddressId?: unknown;
  shippingService?: unknown;
  shippingCost?: unknown;
  paymentMethod?: unknown;
  notes?: unknown;
};

/** The fields `POST /checkout` and `/checkout/draft` require; 400 `BAD_REQUEST` otherwise. */
export function validateMockCheckoutBody(body: MockCheckoutBody | null | undefined) {
  const missing = (['cartId', 'shippingAddressId', 'shippingService'] as const).find(
    (key) => typeof body?.[key] !== 'string' || !(body[key] as string).trim(),
  );
  if (missing) {
    return {
      status: 400,
      error: { code: 'BAD_REQUEST', message: `${missing} is required` },
    } satisfies MockCheckoutError;
  }
  return null;
}

/**
 * `POST /checkout` pricing checks, in the API's order: the server quote, then the
 * client's expected `shippingCost` (409 on mismatch), then a payable total.
 */
export function priceMockCheckout({
  rates,
  body,
  subtotal,
  discount,
}: {
  rates: ReadonlyArray<MockShippingRate>;
  body: MockCheckoutBody;
  subtotal: number;
  discount: number;
}) {
  const rate = resolveMockShippingRate(rates, body.shippingService);
  if (isMockCheckoutError(rate)) {
    return rate;
  }
  if (body.shippingCost !== undefined && body.shippingCost !== null) {
    const expected = Number(body.shippingCost);
    if (expected !== rate.cost) {
      return {
        status: 409,
        error: {
          code: 'SHIPPING_COST_CHANGED',
          message: 'shipping cost changed',
          details: { expected, actual: rate.cost },
        },
      } satisfies MockCheckoutError;
    }
  }
  const totals = computeMockTotals({ subtotal, discount, shipping: rate.cost });
  if (totals.total <= 0) {
    return {
      status: 409,
      error: {
        code: 'ORDER_TOTAL_NOT_PAYABLE',
        message: 'order total is not payable',
        details: { total: totals.total },
      },
    } satisfies MockCheckoutError;
  }
  return { rate, totals };
}

type MockAddressRow = {
  receiverName?: string;
  phone?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
};

/** The `DraftOutput` body `POST /checkout/draft` returns (shipping quoted on the server). */
export function buildMockDraft({
  rates,
  body,
  address,
  subtotal,
  discount,
}: {
  rates: ReadonlyArray<MockShippingRate>;
  body: MockCheckoutBody;
  address: MockAddressRow;
  subtotal: number;
  discount: number;
}) {
  const rate = resolveMockShippingRate(rates, body.shippingService);
  if (isMockCheckoutError(rate)) {
    return rate;
  }
  const draft = {
    cartId: String(body.cartId),
    address: {
      receiverName: address.receiverName ?? '',
      phone: address.phone ?? '',
      addressLine1: address.addressLine1 ?? '',
      ...(address.addressLine2 ? { addressLine2: address.addressLine2 } : {}),
      city: address.city ?? '',
      province: address.province ?? '',
      postalCode: address.postalCode ?? '',
      country: address.country ?? '',
    },
    shippingOption: {
      id: String(body.shippingService),
      courier: rate.courier,
      service: rate.service,
      ...(rate.etd ? { etd: rate.etd } : {}),
      cost: rate.cost,
    },
    ...(typeof body.paymentMethod === 'string' && body.paymentMethod
      ? { paymentMethod: body.paymentMethod }
      : {}),
    ...(typeof body.notes === 'string' && body.notes ? { notes: body.notes } : {}),
    // A total of 0 or less is still returned; checkout refuses it.
    totals: computeMockTotals({ subtotal, discount, shipping: rate.cost }),
  };
  return { draft };
}
