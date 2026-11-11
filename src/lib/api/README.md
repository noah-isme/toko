# Toko API Integration

Complete TypeScript API client implementation for the Toko e-commerce platform.

## Features

- ✅ Full TypeScript support with type safety
- ✅ Automatic token refresh
- ✅ Services consumed by React Query hooks in `src/entities/<domain>/`
- ✅ Zustand store for cart management
- ✅ Authentication context provider
- ✅ Guest cart with merge functionality
- ✅ **Data transformation layer** (snake_case ↔ camelCase)
- ✅ **Unified type system** with entity types
- ✅ Comprehensive error handling
- ✅ Indonesian localization

## Generated Types & Contract Drift

`openapi.yaml` (vendored from `toko-api`) is the source of truth for wire shapes.

```bash
pnpm api:sync       # refresh the vendored spec from ../toko-api
pnpm api:generate   # openapi.yaml -> src/lib/api/generated/schema.d.ts
pnpm api:check      # fails when the committed types are stale
```

`src/lib/api/generated/schema.d.ts` is generated — never edit it by hand;
`pnpm api:generate` overwrites it and CI fails on a diff.

The hand-written types in `types.ts` are not replaced by the generated ones,
because a great deal of code depends on them and they are intentionally looser
in places. Instead `generated/conformance.ts` binds the two together with
type-level assertions: if the backend renames a field, regenerating the schema
makes `pnpm typecheck` fail.

This exists because both of the following shipped undetected — the client and
the mocks agreed with each other while disagreeing with the server, so the
fields simply arrived as `undefined`:

- pagination was sent as `per_page` / `total_items`, read as `perPage` / `totalItems`
- `/auth/me` sent `created_at`, the client read `createdAt`

Pagination is asserted as an _exact_ key match rather than mere assignability,
since that is precisely how it broke.

### Updating the contract

1. Change the backend and its `openapi.yaml`.
2. `pnpm api:sync && pnpm api:generate`.
3. `pnpm typecheck` — a failure in `conformance.ts` means client types in
   `types.ts` need the same change.

## Architecture

The API layer uses a clean architecture with:

1. **Services** (`/services`) - Direct API communication with backend
2. **Mappers** (`/mappers`) - Transform between API format (snake_case) and app format (camelCase)
3. **Types** (`/types.ts`) - Raw API contract types (e.g., `ApiAddressResponse`)
4. **Entities** (`/entities`) - App domain models (e.g., `Address` from `@/entities/address`)
5. **Hooks** (`src/entities/<domain>/`) - React Query integration with entity types (ADR-007).
   This folder no longer contains hooks; an ESLint `no-restricted-imports` rule blocks the removed
   legacy hook modules.

### Data Flow

```
API (snake_case) → Mapper → Entity (camelCase) → Components
                    ↓
              Type-safe transformation
```

## API Services

### Authentication (`authApi`)

- `register()` - Register new user (API returns only the user, so it then logs in and returns `{ user, accessToken }`; throws `REGISTERED_LOGIN_FAILED` if that login fails)
- `login()` - Login with email/password
- `logout()` - Logout current user
- `getCurrentUser()` - Get authenticated user
- `refresh()` - Refresh access token
- `forgotPassword()` - Request password reset
- `resetPassword()` - Reset password with token

### Catalog (`catalogApi`)

- `getCategories()` - List all categories
- `getBrands()` - List all brands
- `getProducts(filters?)` - List products with filters
- `getProduct(slug)` - Get product details
- `getRelatedProducts(slug)` - Get related products

### Cart (`cartApi`)

- `createCart()` - Create guest cart
- `getCart(cartId)` - Get cart details
- `addItem()` - Add item to cart
- `updateItem()` - Update item quantity
- `removeItem()` - Remove item from cart
- `applyVoucher()` - Apply discount voucher
- `removeVoucher()` - Remove voucher
- `getShippingQuote()` - Get shipping rates
- `getTaxQuote()` - Get tax calculation
- `mergeCart()` - Merge guest cart to user cart

### Orders (`ordersApi`)

- `checkout()` - Create order from cart
- `getOrders()` - List user orders
- `getOrder(orderId)` - Get order details
- `cancelOrder(orderId)` - Cancel order
- `getShipment(orderId)` - Track shipment

### Address (`addressApi`)

- `getAddresses()` - List user addresses
- `createAddress()` - Create new address
- `updateAddress()` - Update address
- `deleteAddress()` - Delete address

## React Hooks

React Query hooks live with their domain under `src/entities/` (ADR-007). The
`@/lib/api` barrel exports services, utilities, constants and types only.

| Domain        | Module                           | Hooks                                                                                                                                                                                             |
| ------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog       | `@/entities/catalog/hooks`       | `useCategories`, `useBrands`, `useProducts`, `useProduct`, `useRelatedProducts`, `useFrequentlyBoughtTogether`, `useCustomersAlsoViewed`, `usePersonalizedRecommendations`, `useTrendingProducts` |
| Cart          | `@/entities/cart/hooks`          | `useCartQuery`, `useAddToCartMutation`, `useUpdateCartItemMutation`, `useRemoveCartItemMutation`                                                                                                  |
| Orders        | `@/entities/orders/api/hooks`    | `useOrdersQuery`, `useOrderQuery`, `useCancelOrderMutation`, `useOrders`, `useShipment`                                                                                                           |
| Notifications | `@/entities/notifications/hooks` | `useNotifications`, `useUnreadNotificationCount`, `useMarkNotificationRead`, `useMarkAllNotificationsRead`                                                                                        |
| Address       | `@/entities/address/hooks`       | address list/create/update/delete/set-default hooks                                                                                                                                               |
| Checkout      | `@/entities/checkout/api/hooks`  | checkout hooks                                                                                                                                                                                    |
| Admin         | `@/entities/admin/hooks`         | admin hooks                                                                                                                                                                                       |

Query keys are defined next to the hooks (`src/entities/<domain>/keys.ts`);
`src/lib/api/queryKeys.ts` keeps only keys shared across domains (for example
`queryKeys.cart()`).

```typescript
import { useAddToCartMutation, useCartQuery } from '@/entities/cart/hooks';
import { useProducts } from '@/entities/catalog/hooks';

// Fetch products with filters
const { data, isLoading, error } = useProducts({
  category: 'electronics',
  minPrice: 100000,
  sort: 'price:asc',
});

// Get cart
const { data: cart } = useCartQuery(cartId);

// Add to cart with an optimistic mutation
const { mutate } = useAddToCartMutation();
mutate({ productId: 'xxx', quantity: 1, name, price, cartId });
```

## Cart Management

Use the Zustand cart store for managing cart state:

```typescript
import { useCartStore } from '@/stores/cart-store';

function CartButton() {
  const { cartId, initGuestCart } = useCartStore();

  // Initialize cart for guest users
  useEffect(() => {
    if (!cartId) {
      initGuestCart();
    }
  }, [cartId]);

  return <button>Cart</button>;
}
```

## Authentication

Use the AuthProvider for managing auth state:

```typescript
// app/layout.tsx
import { AuthProvider } from '@/components/providers/AuthProvider';

export default function RootLayout({ children }) {
  return (
    <html>
      <body>
        <AuthProvider>
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}

// Any component
import { useAuth } from '@/components/providers/AuthProvider';

function Profile() {
  const { user, isAuthenticated, logout } = useAuth();

  if (!isAuthenticated) {
    return <LoginForm />;
  }

  return (
    <div>
      <p>Welcome, {user.name}</p>
      <button onClick={logout}>Logout</button>
    </div>
  );
}
```

## Guest to Authenticated Flow

The cart automatically merges when a guest user logs in:

```typescript
const { login } = useAuth();
const mergeGuestCart = useCartStore((s) => s.mergeGuestCart);

async function handleLogin(email: string, password: string) {
  await login({ email, password });
  // Cart is automatically merged in AuthProvider
  router.push('/');
}
```

## Utilities

Currency and date formatting is locale-aware and lives outside this module: components use
`useFormat()` from `@/shared/i18n/use-format` (or next-intl's `useFormatter()`/`getFormatter()`),
plain code uses `formatCurrency(amount, locale)`/`formatDate(date, locale)` from
`@/shared/i18n/format` (`Rp 12.000.000` in `id`, `IDR 12,000,000` in `en`).

```typescript
import { getErrorMessage } from '@/lib/api';

// Get user-friendly error messages
try {
  await api.addToCart(...);
} catch (error) {
  toast.error(getErrorMessage(error));
}
```

## Constants

```typescript
import { ORDER_STATUS_LABELS, PAYMENT_METHOD_LABELS, PRODUCT_SORT_OPTIONS } from '@/lib/api';

// Display order status
const status = ORDER_STATUS_LABELS[order.status];
// { label: 'Dikirim', color: 'purple', icon: 'truck' }

// Payment method label
PAYMENT_METHOD_LABELS['bank_transfer']; // "Transfer Bank"
```

## Environment Variables

Add to `.env.local`:

```bash
# API Base URL
NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1

# For production
NEXT_PUBLIC_API_URL=https://api.toko.com/api/v1
```

## Error Handling

The API client provides comprehensive error handling:

```typescript
import { ApiClientError, getErrorMessage } from '@/lib/api';

try {
  await cartApi.addItem(cartId, data);
} catch (error) {
  if (error instanceof ApiClientError) {
    // Access error details
    console.log(error.code); // 'OUT_OF_STOCK'
    console.log(error.status); // 400
    console.log(error.message); // 'Product is out of stock'
  }

  // Get localized error message
  toast.error(getErrorMessage(error));
}
```

## Type Safety

All API responses are fully typed:

```typescript
import type { Product, Cart, Order } from '@/lib/api';

const product: Product = await catalogApi.getProduct('samsung-s24');
const cart: Cart = await cartApi.getCart(cartId);
const order: Order = await ordersApi.getOrder(orderId);
```

## Testing

The API client uses the same fetch-based infrastructure, making it easy to mock:

```typescript
// vitest.setup.ts
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';

const server = setupServer(
  http.get('/api/v1/products', () => {
    return HttpResponse.json({
      data: [
        /* mock products */
      ],
      pagination: { page: 1, perPage: 20, totalItems: 100 },
    });
  }),
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
```

## License

MIT
