import { buildAdminTaxonomy, toAdminOrderRow } from '../factories/admin';
import { stableUuid } from '../factories/product';
import { adminOrders, adminProducts, brands, categories } from '../fixtures';

import {
  adminSettings,
  bulkPrice,
  bulkStatus,
  bulkStock,
  decorateProduct,
  exportOrdersCsv,
  exportProductsCsv,
  filterAndSortProducts,
  importCsv,
  resolveInventory,
  resolveSettings,
  stockCounts,
  syncProductStock,
  validateProductCatalogFields,
} from './admin-catalog';
import { isAdminRequest, tokenTenantRole } from './auth';
import { isRevenueOrder, resolveReports } from './reports';
import { adminStore, sessionValue, type AdminStore } from './session';
import { adminRoutePermission, effectiveTenantRole, ROLE_PERMISSIONS, resolveStaff } from './staff';
import type { MockRequest, MockResult } from './types';

import type {
  AdminOrderStatus,
  AdminProductDetail,
  AdminProductInput,
  AdminRefundNeededPayment,
} from '@/entities/admin/types';

/** `AdminOrderStatusPatchRequest`: PENDING_PAYMENT, PAID and EXPIRED are never settable. */
const ADMIN_SETTABLE_ORDER_STATUSES = [
  'PACKED',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
];

function forbidden(message: string, required: string): MockResult {
  return { status: 403, error: { code: 'FORBIDDEN', message, details: { required } } };
}
const NOT_FOUND = { status: 404, error: { code: 'NOT_FOUND', message: 'Not Found' } };

function store(sessionId: string): AdminStore {
  return adminStore(sessionId, () => ({ products: adminProducts, orders: adminOrders }));
}

function paginate<T>(rows: T[], searchParams: URLSearchParams) {
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
  const perPage = Math.max(1, parseInt(searchParams.get('limit') || '20', 10));
  const start = (page - 1) * perPage;
  return {
    data: rows.slice(start, start + perPage),
    pagination: { page, perPage, totalItems: rows.length },
  };
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function findProduct(admin: AdminStore, idOrSlug: string) {
  return admin.products.find((p) => p.id === idOrSlug || p.slug === idOrSlug);
}

/** Applies an `AdminProductInput` patch; keys absent from `input` stay unchanged. */
function applyProductInput(product: AdminProductDetail, input: AdminProductInput) {
  const now = new Date().toISOString();
  const { images, specs, variants: _variants, ...fields } = input;
  Object.assign(product, fields, { updatedAt: now });
  if (input.categoryId !== undefined) {
    product.categoryName = categories.find((c) => c.id === input.categoryId)?.name ?? null;
  }
  if (input.brandId !== undefined) {
    product.brandName = brands.find((b) => b.id === input.brandId)?.name ?? null;
  }
  if (images) {
    product.images = images.map((url, index) => ({
      id: `${product.id}-image-${index + 1}`,
      url,
      sortOrder: index,
    }));
  }
  if (specs) product.specs = specs;
  if (input.variants?.[0]?.stock !== undefined) {
    product.stock = input.variants[0].stock;
    if (product.variants[0]) {
      product.variants[0].stock = input.variants[0].stock;
      syncProductStock(product);
    }
  }
  return product;
}

/** Rows matching the shared list/export filters (search, category, brand, inStock, status, stockStatus, sort). */
function filteredProducts(
  admin: AdminStore,
  searchParams: URLSearchParams,
  settings: Record<string, unknown>,
) {
  const search = (searchParams.get('search') || searchParams.get('q') || '').toLowerCase();
  const category = searchParams.get('category');
  const brand = searchParams.get('brand');
  const inStock = searchParams.get('inStock');
  const categoryId = categories.find((c) => c.slug === category)?.id ?? category;
  const brandId = brands.find((b) => b.slug === brand)?.id ?? brand;

  const rows = admin.products
    .filter(
      (p) =>
        !search || [p.title, p.slug, p.sku ?? ''].some((f) => f.toLowerCase().includes(search)),
    )
    .filter((p) => !category || p.categoryId === categoryId)
    .filter((p) => !brand || p.brandId === brandId)
    .filter((p) => inStock === null || p.inStock === (inStock === 'true'));
  return filterAndSortProducts(rows, searchParams, settings);
}

function listProducts(
  admin: AdminStore,
  searchParams: URLSearchParams,
  settings: Record<string, unknown>,
): MockResult {
  const filtered = filteredProducts(admin, searchParams, settings);
  if ('error' in filtered) return filtered.error;
  return paginate(
    // List rows omit the detail-only collections.
    filtered.rows.map((source) => {
      const { images: _i, specs: _s, variants: _v, ...row } = source;
      return decorateProduct(row, source, settings);
    }),
    searchParams,
  );
}

function createProduct(admin: AdminStore, input: AdminProductInput): MockResult {
  if (!input.title || input.price === undefined) {
    return {
      status: 400,
      error: { code: 'VALIDATION_ERROR', message: 'title and price are required' },
    };
  }
  const invalid = validateProductCatalogFields(input as Record<string, unknown>);
  if (invalid) return invalid;
  admin.created += 1;
  const slug = input.slug || slugify(input.title);
  const id = stableUuid(`admin-created:${slug}:${admin.created}`);
  const now = new Date().toISOString();
  const product: AdminProductDetail = {
    id,
    title: input.title,
    slug,
    price: input.price,
    inStock: input.inStock ?? true,
    stock: input.variants?.[0]?.stock ?? 0,
    badges: [],
    variantCount: 1,
    sku: input.variants?.[0]?.sku ?? null,
    createdAt: now,
    updatedAt: now,
    images: [],
    specs: [],
    variants: [],
    status: 'published',
  };
  applyProductInput(product, input);
  product.variants = [
    {
      id: `${id}-variant-1`,
      sku: product.sku,
      price: product.price,
      stock: product.stock,
      attributes: {},
    },
  ];
  admin.products.unshift(product);
  return { status: 201, data: { id, slug } };
}

function resolveProducts(
  admin: AdminStore,
  req: MockRequest,
  parts: string[],
): MockResult | undefined {
  const { method, body, searchParams } = req;
  const settings = adminSettings(req.sessionId);
  if (parts.length === 1) {
    if (method === 'GET') return listProducts(admin, searchParams, settings);
    if (method === 'POST') return createProduct(admin, body ?? {});
    return undefined;
  }
  if (parts.length === 2 && parts[1] === 'export' && method === 'GET') {
    const filtered = filteredProducts(admin, searchParams, settings);
    return 'error' in filtered ? filtered.error : exportProductsCsv(filtered.rows, settings);
  }
  if (parts.length === 2 && parts[1] === 'import' && method === 'POST') {
    return importCsv(admin, body, searchParams);
  }
  if (parts.length === 3 && parts[1] === 'bulk' && method === 'POST') {
    if (parts[2] === 'price') return bulkPrice(admin, body);
    if (parts[2] === 'stock') return bulkStock(admin, body);
    if (parts[2] === 'status') return bulkStatus(admin, body);
  }

  const product = findProduct(admin, parts[1]);
  if (!product) return NOT_FOUND;

  if (parts.length === 2) {
    if (method === 'GET') return { data: decorateProduct(product, product, settings) };
    if (method === 'PATCH' || method === 'PUT') {
      const invalid = validateProductCatalogFields(body ?? {});
      if (invalid) return invalid;
      return { data: decorateProduct(applyProductInput(product, body ?? {}), product, settings) };
    }
    if (method === 'DELETE') {
      admin.products = admin.products.filter((p) => p !== product);
      return { data: { id: product.id } };
    }
  }

  if (parts.length === 3 && parts[2] === 'stock' && method === 'PATCH') {
    if (typeof body?.stock === 'number') {
      product.stock = body.stock;
      product.inStock = body.stock > 0;
      // The backend writes the primary variant's stock.
      if (product.variants[0]) {
        product.variants[0].stock = body.stock;
        syncProductStock(product);
      }
    }
    if (typeof body?.inStock === 'boolean') product.inStock = body.inStock;
    product.updatedAt = new Date().toISOString();
    return { data: { id: product.id, inStock: product.inStock, stock: product.stock } };
  }
  return undefined;
}

/**
 * Order counters. Revenue follows the backend revenue rule (PAID through
 * DELIVERED, not fully refunded; fixtures carry no refunds), and
 * averageOrderValue = totalRevenue / revenueOrders.
 */
function orderStats(admin: AdminStore) {
  const count = (status: AdminOrderStatus) =>
    admin.orders.filter((o) => o.status === status).length;
  const billable = admin.orders.filter(isRevenueOrder);
  const totalRevenue = billable.reduce((sum, o) => sum + o.total, 0);
  return {
    totalOrders: admin.orders.length,
    totalRevenue,
    revenueOrders: billable.length,
    pendingOrders: count('PENDING_PAYMENT'),
    paidOrders: count('PAID'),
    shippedOrders: count('SHIPPED'),
    deliveredOrders: count('DELIVERED'),
    cancelledOrders: count('CANCELLED'),
    averageOrderValue: billable.length ? Math.round(totalRevenue / billable.length) : 0,
  };
}

function resolveOrders(
  admin: AdminStore,
  req: MockRequest,
  parts: string[],
): MockResult | undefined {
  const { method, body, searchParams } = req;
  if (parts.length === 1 && method === 'GET') {
    const status = searchParams.get('status');
    const search = (searchParams.get('search') || '').toLowerCase();
    const rows = admin.orders
      .filter((o) => !status || status === 'all' || o.status === status)
      .filter(
        (o) =>
          !search ||
          [o.orderNumber, o.customerName, o.customerEmail].some((f) =>
            f?.toLowerCase().includes(search),
          ),
      )
      .map(toAdminOrderRow);
    return paginate(rows, searchParams);
  }
  if (parts.length === 2 && parts[1] === 'stats' && method === 'GET') {
    return { data: orderStats(admin) };
  }
  if (parts.length === 2 && parts[1] === 'export' && method === 'GET') {
    return exportOrdersCsv(admin.orders, searchParams);
  }

  const order = admin.orders.find((o) => o.id === parts[1]);
  if (!order) return NOT_FOUND;
  if (parts.length === 2 && method === 'GET') return { data: order };
  if (parts.length === 3 && parts[2] === 'status' && method === 'PATCH') {
    if (!ADMIN_SETTABLE_ORDER_STATUSES.includes(body?.status)) {
      return { status: 400, error: { code: 'VALIDATION_ERROR', message: 'Invalid order status' } };
    }
    order.status = body.status;
    order.updatedAt = new Date().toISOString();
    return { data: toAdminOrderRow(order) };
  }
  return undefined;
}

/**
 * Refund-needed payments (`GET /admin/payments/refund-needed`). A fixed fixture;
 * rows drained with mark-refunded are hidden per mock session so parallel
 * Playwright workers do not affect each other.
 */
const REFUND_NEEDED_PAYMENTS: readonly AdminRefundNeededPayment[] = [
  {
    id: 'a1f3c2d4-0000-4000-8000-000000000001',
    orderId: 'b2e4d3c5-0000-4000-8000-000000000001',
    orderNumber: 'ORD-20261001-0001',
    provider: 'midtrans',
    amount: 249000,
    orderStatus: 'cancelled',
    paidAt: '2026-10-01T08:30:00Z',
    customerEmail: 'budi@example.com',
  },
  {
    id: 'a1f3c2d4-0000-4000-8000-000000000002',
    orderId: 'b2e4d3c5-0000-4000-8000-000000000002',
    orderNumber: 'ORD-20261002-0002',
    provider: 'xendit',
    amount: 1500000,
    orderStatus: 'pending_payment',
    paidAt: '2026-10-02T10:15:00Z',
    customerEmail: 'siti@example.com',
  },
];

function resolvePayments(req: MockRequest, parts: string[]): MockResult | undefined {
  const refunded = sessionValue('refunded-payments', req.sessionId, () => new Set<string>());
  if (parts.length === 2 && parts[1] === 'refund-needed' && req.method === 'GET') {
    const rows = REFUND_NEEDED_PAYMENTS.filter((payment) => !refunded.has(payment.id));
    return paginate(rows, req.searchParams);
  }
  if (parts.length === 3 && parts[2] === 'mark-refunded' && req.method === 'POST') {
    const id = decodeURIComponent(parts[1]);
    const payment = REFUND_NEEDED_PAYMENTS.find((entry) => entry.id === id);
    if (!payment || refunded.has(id)) {
      return {
        status: 409,
        error: { code: 'NOT_REFUNDABLE', message: 'payment is not in the refund-needed set' },
      };
    }
    refunded.add(id);
    return { data: { id: payment.id, orderId: payment.orderId, status: 'refunded' } };
  }
  return undefined;
}

function analyticsOverview(admin: AdminStore, range: string, settings: Record<string, unknown>) {
  const stats = orderStats(admin);
  const sold = new Map<
    string,
    { productId: string; title: string; slug: string; unitsSold: number; revenue: number }
  >();
  for (const order of admin.orders.filter(isRevenueOrder)) {
    for (const item of order.items) {
      const key = item.productId ?? item.slug;
      const entry = sold.get(key) ?? {
        productId: key,
        title: item.title,
        slug: item.slug,
        unitsSold: 0,
        revenue: 0,
      };
      entry.unitsSold += item.qty;
      entry.revenue += item.subtotal;
      sold.set(key, entry);
    }
  }
  return {
    range,
    totalRevenue: stats.totalRevenue,
    revenueOrders: stats.revenueOrders,
    totalOrders: stats.totalOrders,
    totalCustomers: new Set(admin.orders.map((o) => o.userId)).size,
    totalProducts: admin.products.length,
    averageOrderValue: stats.averageOrderValue,
    pendingOrders: stats.pendingOrders,
    paidOrders: stats.paidOrders,
    shippedOrders: stats.shippedOrders,
    deliveredOrders: stats.deliveredOrders,
    cancelledOrders: stats.cancelledOrders,
    ...stockCounts(admin, settings),
    topProducts: [...sold.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 5),
  };
}

/**
 * Admin endpoints backed by a per-session store seeded from the fixtures.
 * Authorization follows the backend: a staff tenant role is required (403
 * `details.required = "staff"`), then the route's permission, or the global
 * admin role (`MOCK_ADMIN_TOKEN`) for platform routes. Admin endpoints that
 * are not implemented here return 404.
 */
export function resolveAdmin(req: MockRequest): MockResult | undefined {
  if (req.path !== 'admin' && !req.path.startsWith('admin/')) return undefined;
  const tokenRole = tokenTenantRole(req.headers);
  const role = effectiveTenantRole(req.sessionId, tokenRole);
  if (role === 'customer') return forbidden('staff role required', 'staff');

  const parts = req.path.split('/').slice(1);
  const required = adminRoutePermission(parts, req.method);
  if (required === 'platform-admin' && !isAdminRequest(req.headers)) {
    return forbidden('insufficient permissions', required);
  }
  if (required && required !== 'platform-admin') {
    const missing = required.find((permission) => !ROLE_PERMISSIONS[role].includes(permission));
    if (missing) return forbidden('insufficient permissions', missing);
  }

  const staff = resolveStaff(req, parts, role, tokenRole);
  if (staff) return staff;

  const admin = store(req.sessionId);
  const countBy = (key: 'categoryId' | 'brandId', id: string) =>
    admin.products.filter((p) => p[key] === id).length;

  let result: MockResult | undefined;
  if (parts[0] === 'products') result = resolveProducts(admin, req, parts);
  else if (parts[0] === 'orders') result = resolveOrders(admin, req, parts);
  else if (parts[0] === 'payments') result = resolvePayments(req, parts);
  else if (parts[0] === 'reports')
    result = resolveReports(admin, req.method, parts, req.searchParams);
  else if (parts.length === 1 && req.method === 'GET' && parts[0] === 'categories') {
    result = { data: categories.map((c) => buildAdminTaxonomy(c, countBy('categoryId', c.id))) };
  } else if (parts.length === 1 && req.method === 'GET' && parts[0] === 'brands') {
    result = { data: brands.map((b) => buildAdminTaxonomy(b, countBy('brandId', b.id))) };
  } else if (parts.join('/') === 'analytics/overview' && req.method === 'GET') {
    result = {
      data: analyticsOverview(
        admin,
        req.searchParams.get('range') || '30d',
        adminSettings(req.sessionId),
      ),
    };
  } else if (parts[0] === 'inventory') {
    result = resolveInventory(
      admin,
      adminSettings(req.sessionId),
      req.method,
      parts,
      req.body,
      req.searchParams,
    );
  } else if (parts.length === 1 && parts[0] === 'settings') {
    result = resolveSettings(adminSettings(req.sessionId), req.method, req.body);
  }
  return result ?? NOT_FOUND;
}
