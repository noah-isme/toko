import { createHash } from 'node:crypto';

import { expect, test, type APIResponse, type Page } from '@playwright/test';

import { CSRF_PAIR } from './fixtures/real-api-auth.fixture';

/**
 * Order flow against the REAL toko-api (no MSW, no NEXT_PUBLIC_API_URL=mock).
 *
 * One serial journey that shares a single browser session:
 *   register -> log out -> log in -> browse -> product -> cart -> checkout
 *   (address, shipping, payment) -> place order -> cross-check the order through
 *   the API -> order history/detail -> advance the payment -> negative checks.
 *
 * Prerequisites and the run command are in README-visual-real-api.md
 * ("Order flow (real API)").
 */

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080/api/v1').replace(
  /\/$/,
  '',
);
const TENANT_ID = process.env.NEXT_PUBLIC_TENANT_ID?.trim();

// Test-only server key. It has to equal the MIDTRANS_SERVER_KEY the API process was
// started with; without it the payment webhook cannot be signed and step 7 is skipped.
const WEBHOOK_KEY = process.env.PLAYWRIGHT_MIDTRANS_SERVER_KEY?.trim();

const PASSWORD = 'Password123!';
const RUN_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const EMAIL = `e2e.order.${RUN_ID}@example.com`;
const RECEIVER = `E2E Penerima ${RUN_ID}`;

// Location data shipped with the storefront (entities/address/data/id-region.ts).
// Picking district + ward from the dropdowns fills the postal code locally, so the
// form never calls the external geocoder that validates free-typed postal codes.
const ADDRESS = {
  receiverName: RECEIVER,
  phone: '081234567890',
  addressLine1: 'Jl. Jenderal Sudirman No. 1',
  province: 'DKI Jakarta',
  city: 'Jakarta Selatan',
  district: 'Setiabudi',
  ward: 'Karet',
  postalCode: '12920',
};

type ApiProduct = {
  id: string;
  title: string;
  slug: string;
  price: number;
  inStock: boolean;
  stock: number;
};

type ApiVariant = {
  id: string;
  price: number;
  stock: number;
  attributes: Record<string, string>;
};

type DraftTotals = {
  subtotal: number;
  discount: number;
  tax: number;
  shipping: number;
  total: number;
};

/** One `POST /checkout/draft` the storefront made, with the server's answer. */
type DraftSnapshot = {
  request: {
    cartId: string;
    shippingAddressId: string;
    shippingService: string;
    paymentMethod?: string;
  };
  status: number;
  totals: DraftTotals;
  shippingCost: number;
};

type PlacedOrder = {
  orderId: string;
  orderNumber: string;
  status: string;
  total: number;
  paymentUrl: string;
  paymentExpiry: string | null;
};

/** Everything the UI showed, recorded so later steps can compare against the API. */
const journey: {
  token: string;
  product: ApiProduct;
  variant: ApiVariant;
  variantLabel: string;
  quantity: number;
  ui: { subtotal: number; tax: number; shipping: number; total: number };
  shippingLabel: string;
  /** Every draft the checkout page requested, in order; the last one priced the order. */
  drafts: DraftSnapshot[];
  placed: PlacedOrder;
} = {
  token: '',
  product: undefined as unknown as ApiProduct,
  variant: undefined as unknown as ApiVariant,
  variantLabel: '',
  quantity: 1,
  ui: { subtotal: 0, tax: 0, shipping: 0, total: 0 },
  shippingLabel: '',
  drafts: [],
  placed: undefined as unknown as PlacedOrder,
};

/**
 * Matches a formatted IDR amount. The storefront is not consistent: checkout and order
 * pages use id-ID ("Rp 249.000") while the shared <Price> component used by the product
 * page, drawer and cart defaults to en-US ("IDR 249,000.00"); the confirmation page adds
 * decimals ("Rp 249.000,00"). Every variant must carry the same amount.
 */
function idr(amount: number): RegExp {
  const grouped = (separator: string) =>
    String(Math.abs(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  const sign = amount < 0 ? '-\\s*' : '';
  return new RegExp(
    `${sign}(?:Rp|IDR)\\s*(?:${grouped('\\.')}|${grouped(',')})(?:[.,]00)?(?![.,]?\\d)`,
  );
}

/** Reads "Rp 1.234.567" (or any id-ID currency text) back into a number. */
function parseIdr(text: string | null): number {
  const digits = (text ?? '').replace(/[^\d]/g, '');
  if (!digits) throw new Error(`No amount found in "${text}"`);
  return Number(digits);
}

function apiHeaders(token?: string): Record<string, string> {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(TENANT_ID ? { 'X-Tenant-ID': TENANT_ID } : {}),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function readData<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${response.status()} ${body}`).toBeTruthy();
  return (JSON.parse(body) as { data: T }).data;
}

async function dismissCookieDialog(page: Page) {
  const accept = page.getByRole('button', { name: /^(Terima Semua|Accept All)$/ });
  if (await accept.isVisible().catch(() => false)) {
    await accept.click();
    await expect(accept).toBeHidden();
  }
}

async function accessToken(page: Page): Promise<string> {
  return (await page.evaluate(() => window.localStorage.getItem('accessToken'))) ?? '';
}

test.describe.configure({ mode: 'serial' });

test.describe('Order flow (real API)', () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    // public/sw.js (the push worker) answers page loads cache-first, so a reload of e.g.
    // /checkout/review can be served from a stale, never-hydrated snapshot. The worker is
    // not part of the journey under test, so keep it out for a deterministic run.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await page.context().close();
  });

  test('1. registers a fresh customer and logs in through the UI', async ({ request }) => {
    await page.goto('/register');
    await dismissCookieDialog(page);

    await page.fill('input[name="name"]', 'E2E Order Flow');
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.fill('input[name="confirmPassword"]', PASSWORD);
    await page.check('input[name="acceptTerms"]');
    const [registerResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && response.url().endsWith('/auth/register'),
      ),
      page.getByRole('button', { name: /^(Daftar|Register)$/ }).click(),
    ]);
    // No email verification is needed locally, so a UI registration creates a usable account.
    expect(registerResponse.status()).toBe(201);
    await expect(page).toHaveURL(/\/$/);
    // Registration signs the new user in, so an access token is stored.
    await expect.poll(() => accessToken(page)).not.toBe('');

    // Log out (clean browser state) and exercise the login form explicitly.
    await page.context().clearCookies();
    await page.evaluate(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
    });

    await page.goto('/login');
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.locator('[data-testid="login-submit"]').click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => accessToken(page)).not.toBe('');
    journey.token = await accessToken(page);

    const me = await readData<{ email: string }>(
      await request.get(`${API_URL}/auth/me`, { headers: apiHeaders(journey.token) }),
    );
    expect(me.email).toBe(EMAIL);
  });

  test('2. browses the catalog, opens a product and adds it to the cart', async ({ request }) => {
    // First in-stock product that can take two units (quantity is bumped in the cart later).
    const list = await readData<ApiProduct[]>(
      await request.get(`${API_URL}/products?limit=50`, { headers: apiHeaders() }),
    );
    let chosen: { product: ApiProduct; variant: ApiVariant } | undefined;
    for (const candidate of list.filter((item) => item.inStock && item.stock >= 2)) {
      const detail = await readData<{ variants: ApiVariant[] }>(
        await request.get(`${API_URL}/products/${candidate.slug}`, { headers: apiHeaders() }),
      );
      const variant = detail.variants.find((item) => item.stock >= 2);
      if (variant) {
        chosen = { product: candidate, variant };
        break;
      }
    }
    expect(chosen, 'the seeded catalog needs an in-stock product with >= 2 units').toBeDefined();
    journey.product = chosen!.product;
    journey.variant = chosen!.variant;
    journey.variantLabel =
      Object.values(journey.variant.attributes).join(' / ') || String(journey.variant.id);

    // Browse: the catalog lists the product; open it from its card when it is on the first page.
    await page.goto('/products');
    const cards = page.locator('[data-testid="product-card"]');
    await expect(cards.first()).toBeVisible();
    const card = cards.filter({ hasText: journey.product.title }).first();
    if (await card.isVisible()) {
      await card.getByRole('link').first().click();
    } else {
      await page.goto(`/products/${journey.product.slug}`);
    }
    await expect(page).toHaveURL(new RegExp(`/products/${escapeRegExp(journey.product.slug)}$`));

    // Product detail: title and the price of the selected variant.
    await expect(page.locator('[data-testid="product-title"]')).toHaveText(journey.product.title);
    await page
      .getByRole('button', { name: new RegExp(`^${escapeRegExp(journey.variantLabel)}\\b`) })
      .click();
    await expect(page.locator('[data-testid="product-price"]')).toContainText(
      idr(journey.variant.price),
    );

    // The guest/user cart is created asynchronously on first load; adding before it exists is dropped.
    await expect(page.locator('[data-testid="add-to-cart"]')).toBeEnabled();
    await page.locator('[data-testid="add-to-cart"]').click();

    // Cart badge, then the cart drawer with the item and the right price.
    const cartButton = page.getByRole('button', {
      name: /^(Buka keranjang berisi 1 barang|Open cart with 1 item)$/,
    });
    await expect(cartButton).toBeVisible();
    await expect(cartButton).toContainText('1');
    await cartButton.click();
    const drawer = page.getByRole('dialog', { name: /^(Keranjang Anda|Your cart)$/ });
    await expect(drawer).toContainText(journey.product.title);
    await expect(drawer).toContainText(/(Jumlah|Jml|Qty): 1/);
    await expect(drawer).toContainText(idr(journey.variant.price));
    await drawer.getByRole('button', { name: /^(Tutup|Close)$/ }).click();
    await expect(drawer).toBeHidden();

    // Cart page: raise the quantity to 2 and check the line total.
    await page.goto('/cart');
    const item = page.locator('[data-testid="cart-item"]');
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(journey.product.title);
    await item.getByRole('button', { name: 'Tambah jumlah' }).click();
    journey.quantity = 2;
    await expect(item.locator('[aria-live="polite"]')).toHaveText('2');
    await expect(item).toContainText(idr(journey.variant.price * journey.quantity));
    await expect(
      page.getByRole('button', {
        name: /^(Buka keranjang berisi 2 barang|Open cart with 2 items)$/,
      }),
    ).toBeVisible();
    journey.ui.subtotal = journey.variant.price * journey.quantity;
  });

  test('3. checks out: adds an address, picks shipping and a payment method', async () => {
    // The checkout summary is the server's draft; record every draft so the totals the
    // shopper sees can be compared with what POST /checkout/draft answered.
    const pendingDrafts: Array<Promise<void>> = [];
    page.on('response', (response) => {
      const request = response.request();
      if (request.method() !== 'POST' || !response.url().endsWith('/checkout/draft')) return;
      pendingDrafts.push(
        (async () => {
          const body = (await response.json().catch(() => null)) as {
            data?: { totals: DraftTotals; shippingOption: { cost: number } };
          } | null;
          if (!body?.data) return;
          journey.drafts.push({
            request: request.postDataJSON(),
            status: response.status(),
            totals: body.data.totals,
            shippingCost: body.data.shippingOption.cost,
          });
        })(),
      );
    });

    await page.getByRole('link', { name: /Lanjut ke Pembayaran/ }).click();
    await expect(page).toHaveURL(/\/checkout$/);
    await expect(
      page.getByRole('heading', { name: /^(Alamat & Pengiriman|Alamat pengiriman)$/ }),
    ).toBeVisible();

    // Add an address through the address book. District and ward come from local data.
    await page.getByRole('button', { name: 'Tambah alamat' }).first().click();
    const manager = page.getByRole('dialog', { name: 'Kelola alamat' });
    await manager.getByRole('button', { name: 'Tambah alamat', exact: true }).click();
    const form = page.locator('form').filter({ has: page.getByLabel('Nama penerima') });
    await form.getByLabel('Nama penerima').fill(ADDRESS.receiverName);
    await form.getByLabel('Nomor telepon').fill(ADDRESS.phone);
    await form.getByLabel('Alamat utama').fill(ADDRESS.addressLine1);
    await form.getByLabel('Provinsi').fill(ADDRESS.province);
    await form.getByLabel('Kota / Kabupaten').fill(ADDRESS.city);
    await form.getByLabel('Kecamatan').selectOption(ADDRESS.district);
    await form.getByLabel('Kelurahan').selectOption(ADDRESS.ward);
    await expect(form.getByLabel('Kode pos')).toHaveValue(ADDRESS.postalCode);
    await form.getByRole('button', { name: 'Simpan alamat' }).click();
    await expect(form).toBeHidden();
    await manager.getByRole('button', { name: /^(Tutup|Close)$/ }).click();
    await expect(manager).toBeHidden();

    // The new address is selected and the deterministic provider quotes shipping for it.
    const selectedAddress = page.getByRole('radio', { name: new RegExp(ADDRESS.receiverName) });
    await expect(selectedAddress).toBeChecked();
    await expect(
      page.getByRole('heading', { name: /^(Opsi Pengiriman|Shipping Options)$/ }),
    ).toBeVisible();
    const shippingOptions = page.getByRole('radio', { name: /^\w+ - \w+ Estimasi/ });
    await expect(shippingOptions).not.toHaveCount(0);

    // Choose the last quoted service, which differs from the pre-selected first one.
    const choice = shippingOptions.last();
    const choiceCard = choice.locator('xpath=ancestor::label');
    const choiceText = ((await choiceCard.textContent()) ?? '').replace(/\s+/g, ' ');
    const quoted = /^(\w+) - (\w+)\b.*Rp\s*([\d.]+)$/.exec(choiceText.trim());
    expect(quoted, `unexpected shipping option text "${choiceText}"`).not.toBeNull();
    journey.shippingLabel = `${quoted![1]} - ${quoted![2]}`;
    const quotedCost = parseIdr(quoted![3]);
    await choice.check({ force: true });
    await expect(choice).toBeChecked();

    // Payment method that needs no external gateway: manual bank transfer.
    const bankTransfer = page.getByRole('radio', { name: /Transfer Bank/ });
    await bankTransfer.click();
    await expect(bankTransfer).toHaveAttribute('aria-checked', 'true');

    // Order summary: subtotal + tax + shipping (no discount applied).
    const summary = page.locator('#checkout-order-summary');
    const row = (label: RegExp) =>
      summary.locator('dl > div').filter({ has: page.locator('dt', { hasText: label }) });
    await expect(row(/^Subtotal$/).locator('dd')).toContainText(idr(journey.ui.subtotal));
    await expect(row(/^(Diskon|Discount)$/)).toHaveCount(0);
    const shippingText = await row(/^(Ongkos kirim|Pengiriman|Shipping)$/)
      .locator('dd')
      .textContent();
    journey.ui.shipping = parseIdr(shippingText);
    expect(journey.ui.shipping).toBe(quotedCost);
    journey.ui.tax = parseIdr(
      await row(/^(Pajak|Tax)/)
        .locator('dd')
        .textContent(),
    );
    const totalText = await summary
      .getByText('Total', { exact: true })
      .locator('xpath=following-sibling::span')
      .textContent();
    journey.ui.total = parseIdr(totalText);
    expect(journey.ui.total).toBe(journey.ui.subtotal + journey.ui.tax + journey.ui.shipping);

    // The summary shows the server draft, not a client-side sum: the last draft the page
    // requested (after the final shipping and payment choice) carries the same amounts.
    await Promise.all(pendingDrafts);
    expect(journey.drafts.length, 'the checkout page requested no draft').toBeGreaterThan(0);
    const lastDraft = journey.drafts[journey.drafts.length - 1];
    expect(lastDraft.status).toBe(201);
    // The option's text runs the service and "Estimasi" together ("YESEstimasi ..."), so
    // compare by prefix: the draft was requested for the service the shopper picked.
    const draftService = lastDraft.request.shippingService.split('-').slice(1).join('-');
    expect(journey.shippingLabel.split(' - ')[1].toLowerCase()).toMatch(
      new RegExp(`^${escapeRegExp(draftService.toLowerCase())}`),
    );
    expect(lastDraft.shippingCost).toBe(journey.ui.shipping);
    expect(lastDraft.totals).toMatchObject({
      subtotal: journey.ui.subtotal,
      tax: journey.ui.tax,
      shipping: journey.ui.shipping,
      total: journey.ui.total,
    });
  });

  test('3b. the draft the API returns today still equals the summary total', async ({
    request,
  }) => {
    // Independent of the page: ask the API for the same draft again.
    const lastDraft = journey.drafts[journey.drafts.length - 1];
    const draft = await readData<{
      totals: DraftTotals;
      shippingOption: { cost: number };
    }>(
      await request.post(`${API_URL}/checkout/draft`, {
        headers: apiHeaders(journey.token),
        // Shipping cost is ignored by the draft: a bogus one must not change the answer.
        data: { ...lastDraft.request, shippingCost: 1 },
      }),
    );
    expect(draft.totals.total).toBe(journey.ui.total);
    expect(draft.shippingOption.cost).toBe(journey.ui.shipping);
    expect(draft.totals.total).toBe(
      draft.totals.subtotal - draft.totals.discount + draft.totals.tax + draft.totals.shipping,
    );
  });

  test('4. places the order and lands on the payment page', async () => {
    const [checkoutResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && response.url().endsWith('/checkout'),
      ),
      // With a gateway-backed API the app leaves for the provider's hosted page. That
      // third-party host is the only thing replaced here, so the run stays offline-safe.
      page.route(/^https:\/\/app\.(sandbox\.)?midtrans\.com\//, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>gateway</title><p>payment gateway placeholder</p>',
        }),
      ),
      page.getByRole('button', { name: 'Bayar Sekarang', exact: true }).click(),
    ]);
    // Without PAYMENT_PROVIDER=stub the real API cannot create a payment intent and rejects
    // the checkout (400, and the order it started is left cancelled), see the README.
    expect(checkoutResponse.status(), await checkoutResponse.text()).toBe(201);
    journey.placed = ((await checkoutResponse.json()) as { data: PlacedOrder }).data;
    const placed = journey.placed;

    expect(placed.orderId).toMatch(/^[0-9a-f-]{36}$/);
    expect(placed.orderNumber).toMatch(/^ORD-\d{8}-\d{3,}$/);
    expect(placed.status).toBe('pending_payment');
    expect(placed.total).toBe(journey.ui.total);
    expect(placed.total).toBe(journey.drafts[journey.drafts.length - 1].totals.total);
    // The page asserts the cost it was shown, and that is the server's quote.
    expect(checkoutResponse.request().postDataJSON()).toMatchObject({
      cartId: journey.drafts[journey.drafts.length - 1].request.cartId,
      shippingCost: journey.drafts[journey.drafts.length - 1].shippingCost,
    });

    if (placed.paymentUrl) {
      await expect(page).toHaveURL(placed.paymentUrl);
      await page.goto(`/checkout/review?orderId=${placed.orderId}`);
    }
    await expect(page).toHaveURL(new RegExp(`/checkout/review\\?orderId=${placed.orderId}$`));

    // Payment/review page: the order id, the shipping address and a total that adds up.
    await expect(
      page.getByRole('heading', { name: /^(Tinjau Pesanan|Tinjauan Pesanan|Review Pesanan)$/ }),
    ).toBeVisible();
    await expect(
      page.getByText(new RegExp(`(ID Pesanan|Order ID): ${placed.orderId}`)),
    ).toBeVisible();
    await expect(page.getByText(RECEIVER, { exact: false })).toBeVisible();
    const reviewSummary = page.locator('#checkout-review-summary');
    await expect(reviewSummary.locator('dl > div').filter({ hasText: 'Subtotal' })).toContainText(
      idr(journey.ui.subtotal),
    );
    await expect(
      reviewSummary.locator('dl > div').filter({ hasText: /Ongkos kirim|Pengiriman|Shipping/ }),
    ).toContainText(idr(journey.ui.shipping));
    await expect(
      reviewSummary.getByText('Total', { exact: true }).locator('xpath=following-sibling::span'),
    ).toContainText(idr(placed.total));

    // The page loads the merchant's manual-transfer instructions from the API.
    await expect(page.getByRole('heading', { name: 'Instruksi pembayaran' })).toBeVisible();

    // Manual transfer: upload a payment proof (stored privately against the order by the API).
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.locator('#payment-proof').setInputFiles({
      name: 'bukti-transfer.png',
      mimeType: 'image/png',
      buffer: png,
    });
    await page.getByRole('button', { name: 'Unggah bukti' }).click();
    await expect(page.getByRole('button', { name: 'Bukti terkirim' })).toBeVisible();

    // The order confirmation page shows the human-readable order number and the total.
    await page.goto(`/order/confirmation/${placed.orderId}`);
    await expect(page.getByRole('heading', { name: 'Menunggu Pembayaran' })).toBeVisible();
    await expect(page.getByText(placed.orderNumber, { exact: true })).toBeVisible();
    await expect(
      page.getByText('Total Pembayaran').locator('xpath=following-sibling::p'),
    ).toContainText(idr(placed.total));
  });

  test('5. matches the order stored by the backend', async ({ request }) => {
    const placed = journey.placed;
    const order = await readData<{
      id: string;
      orderNumber: string;
      status: string;
      items: Array<{
        productId: string;
        productSlug: string;
        qty: number;
        unitPrice: number;
        subtotal: number;
      }>;
      pricing: { subtotal: number; discount: number; tax: number; shipping: number; total: number };
      shippingAddress: { receiverName: string; city: string; postalCode: string };
      payment?: { method?: string; status?: string } | null;
    }>(
      await request.get(`${API_URL}/orders/${placed.orderId}`, {
        headers: apiHeaders(journey.token),
      }),
    );

    expect(order.id).toBe(placed.orderId);
    expect(order.orderNumber).toBe(placed.orderNumber);
    expect(order.status).toBe('pending_payment');

    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({
      productId: journey.product.id,
      productSlug: journey.product.slug,
      qty: journey.quantity,
      unitPrice: journey.variant.price,
      subtotal: journey.variant.price * journey.quantity,
    });

    expect(order.pricing).toMatchObject({
      subtotal: journey.ui.subtotal,
      discount: 0,
      tax: journey.ui.tax,
      shipping: journey.ui.shipping,
      total: journey.ui.total,
    });
    expect(order.pricing.total).toBe(
      order.pricing.subtotal - order.pricing.discount + order.pricing.tax + order.pricing.shipping,
    );
    // Shipping and total are the server draft's, as quoted for the chosen service.
    const draftUsed = journey.drafts[journey.drafts.length - 1];
    expect(order.pricing.shipping).toBe(draftUsed.shippingCost);
    expect(order.pricing.total).toBe(draftUsed.totals.total);
    expect(order.shippingAddress).toMatchObject({
      receiverName: ADDRESS.receiverName,
      city: ADDRESS.city,
      postalCode: ADDRESS.postalCode,
    });

    const list = await readData<Array<{ id: string; status: string; itemCount: number }>>(
      await request.get(`${API_URL}/orders`, { headers: apiHeaders(journey.token) }),
    );
    expect(list.find((entry) => entry.id === placed.orderId)).toMatchObject({
      status: 'pending_payment',
    });

    const payment = await readData<{ status: string }>(
      await request.get(`${API_URL}/payments/${placed.orderId}/status`, {
        headers: apiHeaders(journey.token),
      }),
    );
    expect(payment.status).toBe('PENDING');
  });

  test('6. shows the order in order history and order detail', async () => {
    const placed = journey.placed;
    await page.goto('/account/orders');
    await expect(page.getByRole('heading', { name: 'Pesanan Saya' })).toBeVisible();
    // The history card has no test id; anchor on the order number and climb to the card
    // that owns the "Detail" link.
    const entry = page
      .getByText(placed.orderNumber, { exact: true })
      .locator('xpath=ancestor::div[.//a[normalize-space()="Detail"]][1]');
    await expect(entry).toContainText('Menunggu Pembayaran');
    await expect(entry).toContainText(idr(placed.total));
    await entry.getByRole('link', { name: 'Detail' }).click();

    await expect(page).toHaveURL(new RegExp(`/account/orders/${placed.orderId}$`));
    await expect(page.getByRole('heading', { name: placed.orderNumber })).toBeVisible();
    await expect(page.getByText('Menunggu Pembayaran').first()).toBeVisible();
    await expect(page.getByText(journey.product.title).first()).toBeVisible();
    await expect(
      page.getByText(new RegExp(`(Jumlah|Jml|Qty) ${journey.quantity} - `)),
    ).toContainText(idr(journey.variant.price));
    await expect(page.getByText(idr(placed.total)).first()).toBeVisible();
  });

  test('7a. the review page "Bayar Sekarang" creates a payment intent', async () => {
    test.skip(
      !journey.placed.paymentExpiry,
      'Needs an API with a payment gateway (PAYMENT_PROVIDER=stub) to create intents.',
    );
    await page.goto(`/checkout/review?orderId=${journey.placed.orderId}`);
    await page.getByRole('button', { name: 'Bayar Sekarang', exact: true }).click();
    await expect(page.getByText('Token pembayaran:')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Saya Sudah Membayar' })).toBeVisible();
  });

  test('7. advances the payment with a signed webhook and shows the transition in the UI', async ({
    request,
  }) => {
    test.skip(
      !WEBHOOK_KEY,
      'No local way to mark an order paid without a signed gateway callback: the API has no ' +
        'admin "confirm payment" endpoint (PATCH /admin/orders/{id}/status cannot target PAID) ' +
        'and an uploaded transfer proof is only stored. Start the API with PAYMENT_PROVIDER=stub ' +
        'MIDTRANS_SERVER_KEY=<key> and pass the same key as PLAYWRIGHT_MIDTRANS_SERVER_KEY.',
    );
    const placed = journey.placed;
    test.skip(
      !placed.paymentExpiry,
      'The API created no payment intent at checkout (start it with PAYMENT_PROVIDER=stub), ' +
        'so the webhook has no payment row to settle.',
    );

    const signedWebhook = (overrides: Record<string, string> = {}) => {
      const payload = {
        order_id: placed.orderId,
        status_code: '200',
        gross_amount: `${placed.total}.00`,
        transaction_status: 'settlement',
        ...overrides,
      };
      // Midtrans signature_key = SHA512(order_id + status_code + gross_amount + serverKey), a plain digest.
      const signature = createHash('sha512')
        .update(payload.order_id + payload.status_code + payload.gross_amount + WEBHOOK_KEY!)
        .digest('hex');
      return { ...payload, signature_key: signature };
    };
    const webhookUrl = `${API_URL}/webhooks/payment/midtrans`;

    // Order detail before the payment: still waiting.
    const detailUrl = `/account/orders/${placed.orderId}`;
    await page.goto(detailUrl);
    await expect(page.getByRole('heading', { name: placed.orderNumber })).toBeVisible();
    const paymentSummary = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Ringkasan pembayaran' }) });
    await expect(paymentSummary).toContainText('Menunggu Pembayaran');
    await expect(page.getByRole('link', { name: 'Bayar sekarang' })).toBeVisible();

    // A forged callback is rejected and changes nothing.
    const forged = await request.post(webhookUrl, {
      headers: apiHeaders(),
      data: { ...signedWebhook(), signature_key: 'f'.repeat(128) },
    });
    expect(forged.status()).toBe(401);
    const stillPending = await readData<{ status: string }>(
      await request.get(`${API_URL}/payments/${placed.orderId}/status`, {
        headers: apiHeaders(journey.token),
      }),
    );
    expect(stillPending.status).toBe('PENDING');

    // The genuine callback settles the payment.
    const settled = await request.post(webhookUrl, {
      headers: apiHeaders(),
      data: signedWebhook(),
    });
    expect(settled.status(), await settled.text()).toBe(204);

    // Backend state.
    const order = await readData<{
      status: string;
      payment?: { status?: string } | null;
      statusHistory?: Array<{ status: string }>;
    }>(
      await request.get(`${API_URL}/orders/${placed.orderId}`, {
        headers: apiHeaders(journey.token),
      }),
    );
    expect(order.status).toBe('paid');
    expect(order.statusHistory?.map((entry) => entry.status)).toEqual(
      expect.arrayContaining(['pending_payment', 'paid']),
    );
    const payment = await readData<{ status: string }>(
      await request.get(`${API_URL}/payments/${placed.orderId}/status`, {
        headers: apiHeaders(journey.token),
      }),
    );
    expect(payment.status).toBe('PAID');

    // Order detail after the payment: the status moved on.
    await page.reload();
    await expect(page.getByRole('heading', { name: placed.orderNumber })).toBeVisible();
    await expect(paymentSummary).toContainText('Dibayar');
    await expect(paymentSummary).not.toContainText('Menunggu Pembayaran');
    await expect(page.getByRole('link', { name: 'Bayar sekarang' })).toHaveCount(0);

    // Order history: status flipped, and the "pay" shortcut is gone.
    await page.goto('/account/orders');
    const entry = page
      .getByText(placed.orderNumber, { exact: true })
      .locator('xpath=ancestor::div[.//a[normalize-space()="Detail"]][1]');
    await expect(entry).toContainText('Dibayar');
    await expect(entry).not.toContainText('Menunggu Pembayaran');
    await expect(entry.getByRole('link', { name: 'Bayar', exact: true })).toHaveCount(0);

    // The confirmation page agrees.
    await page.goto(`/order/confirmation/${placed.orderId}`);
    await expect(page.getByRole('heading', { name: 'Pembayaran Berhasil' })).toBeVisible();
  });
});

test.describe('Order flow negative checks (real API)', () => {
  let token: string;
  let cartId: string;
  let addressId: string;
  let product: ApiProduct;
  let variant: ApiVariant;

  test.beforeEach(async ({ request }) => {
    // A brand-new customer per test: signed up through the API, no UI involved.
    const email = `e2e.neg.${RUN_ID}.${Math.random().toString(36).slice(2, 7)}@example.com`;
    const headers = { ...apiHeaders(), ...CSRF_PAIR };
    const signup = await request.post(`${API_URL}/auth/register`, {
      headers,
      data: { name: 'E2E Negative', email, password: PASSWORD },
    });
    expect(signup.status(), await signup.text()).toBe(201);
    const login = await readData<{ accessToken: string }>(
      await request.post(`${API_URL}/auth/login`, { headers, data: { email, password: PASSWORD } }),
    );
    token = login.accessToken;

    cartId = (
      await readData<{ cartId: string }>(
        await request.post(`${API_URL}/carts`, { headers: apiHeaders(token), data: {} }),
      )
    ).cartId;
    addressId = (
      await readData<{ id: string }>(
        await request.post(`${API_URL}/users/me/addresses`, {
          headers: apiHeaders(token),
          data: {
            label: 'Rumah',
            receiverName: 'E2E Negative',
            phone: '081234567890',
            addressLine1: 'Jl. Merdeka 1',
            city: ADDRESS.city,
            province: ADDRESS.province,
            postalCode: ADDRESS.postalCode,
            country: 'ID',
            isDefault: true,
          },
        }),
      )
    ).id;

    const products = await readData<ApiProduct[]>(
      await request.get(`${API_URL}/products?limit=50`, { headers: apiHeaders() }),
    );
    product = products.find((item) => item.inStock && item.stock >= 1)!;
    expect(product, 'the seeded catalog needs an in-stock product').toBeDefined();
    const detail = await readData<{ variants: ApiVariant[] }>(
      await request.get(`${API_URL}/products/${product.slug}`, { headers: apiHeaders() }),
    );
    variant = detail.variants.find((item) => item.stock >= 1)!;
  });

  const ordersOf = async (request: import('@playwright/test').APIRequestContext) =>
    readData<unknown[]>(await request.get(`${API_URL}/orders`, { headers: apiHeaders(token) }));

  test('checkout with an empty cart is rejected by the API and creates no order', async ({
    request,
  }) => {
    const response = await request.post(`${API_URL}/checkout`, {
      headers: apiHeaders(token),
      data: {
        cartId,
        shippingAddressId: addressId,
        shippingService: 'jne-REG',
        shippingCost: 15000,
        paymentMethod: 'bank_transfer',
      },
    });
    // The contract page documents 500 for this; the API actually answers a client error.
    expect(response.status()).toBeGreaterThanOrEqual(400);
    expect(response.status()).toBeLessThan(500);
    expect(await response.text()).toMatch(/cart is empty/i);
    expect(await ordersOf(request)).toHaveLength(0);
  });

  test('the checkout page sends a customer with an empty cart back to the cart', async ({
    browser,
  }) => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await context.addInitScript((value) => {
        window.localStorage.setItem('accessToken', value);
      }, token);
      const emptyPage = await context.newPage();
      await emptyPage.goto('/checkout');
      await expect(emptyPage).toHaveURL(/\/cart$/);
      await expect(
        emptyPage.getByRole('heading', { name: 'Keranjang belanja kosong' }),
      ).toBeVisible();
      await expect(emptyPage.getByRole('link', { name: /Lanjut ke Pembayaran/ })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('invalid and excessive quantities are rejected and leave the cart empty', async ({
    request,
  }) => {
    const add = (qty: number) =>
      request.post(`${API_URL}/carts/${cartId}/items`, {
        headers: apiHeaders(token),
        data: { productId: product.id, variantId: variant.id, qty },
      });

    for (const qty of [0, -1]) {
      const response = await add(qty);
      expect(response.status(), `qty=${qty}`).toBe(400);
      expect(await response.text()).toMatch(/qty must be positive/i);
    }
    const tooMany = await add(variant.stock + 1);
    expect(tooMany.status()).toBe(400);
    expect(await tooMany.text()).toMatch(/out of stock/i);

    const cart = await readData<{ items: unknown[] }>(
      await request.get(`${API_URL}/carts/${cartId}`, { headers: apiHeaders(token) }),
    );
    expect(cart.items).toHaveLength(0);
  });

  test('a tampered shippingCost is refused with 409 and creates no order; the quoted rate is accepted', async ({
    request,
  }) => {
    const added = await request.post(`${API_URL}/carts/${cartId}/items`, {
      headers: apiHeaders(token),
      data: { productId: product.id, variantId: variant.id, qty: 1 },
    });
    expect(added.ok(), await added.text()).toBeTruthy();

    // What the server quotes for the service the shopper picks.
    const quotes = await readData<Array<{ service: string; cost: number }>>(
      await request.post(`${API_URL}/carts/${cartId}/quote/shipping`, {
        headers: apiHeaders(token),
        data: { destination: ADDRESS.city, courier: 'jne' },
      }),
    );
    expect(quotes.length).toBeGreaterThan(0);
    const quote = quotes[quotes.length - 1];
    const shippingService = `jne-${quote.service.toLowerCase()}`;
    const base = {
      cartId,
      shippingAddressId: addressId,
      shippingService,
      paymentMethod: 'bank_transfer',
    };

    // The draft prices shipping on the server and equals the quote.
    const draft = await readData<{ totals: DraftTotals; shippingOption: { cost: number } }>(
      await request.post(`${API_URL}/checkout/draft`, {
        headers: apiHeaders(token),
        data: { ...base, shippingCost: 1 },
      }),
    );
    expect(draft.shippingOption.cost).toBe(quote.cost);
    expect(draft.totals.shipping).toBe(quote.cost);
    expect(quote.cost).toBeGreaterThan(1);

    // A tampered or stale cost: 409 SHIPPING_COST_CHANGED, expected = sent, actual = server rate.
    for (const staleCost of [1, quote.cost + 1000, -5]) {
      const refused = await request.post(`${API_URL}/checkout`, {
        headers: apiHeaders(token),
        data: { ...base, shippingCost: staleCost },
      });
      const text = await refused.text();
      expect(refused.status(), `shippingCost=${staleCost}: ${text}`).toBe(409);
      const error = (
        JSON.parse(text) as { error: { code: string; details?: Record<string, number> } }
      ).error;
      expect(error.code).toBe('SHIPPING_COST_CHANGED');
      expect(error.details).toMatchObject({ expected: staleCost, actual: quote.cost });
      expect(await ordersOf(request), `no order after shippingCost=${staleCost}`).toHaveLength(0);
    }

    // Retrying with the cost the server quoted creates the order, priced at the quote.
    const placed = await readData<{ orderId: string; total: number }>(
      await request.post(`${API_URL}/checkout`, {
        headers: apiHeaders(token),
        data: { ...base, shippingCost: quote.cost },
      }),
    );
    expect(placed.total).toBe(draft.totals.total);
    const order = await readData<{ pricing: DraftTotals }>(
      await request.get(`${API_URL}/orders/${placed.orderId}`, { headers: apiHeaders(token) }),
    );
    expect(order.pricing.shipping).toBe(quote.cost);
    expect(order.pricing.total).toBe(draft.totals.total);
    expect(await ordersOf(request)).toHaveLength(1);
  });
});
