/**
 * Compile-time conformance between the hand-written client types and the shapes
 * the backend actually documents in `openapi.yaml`.
 *
 * This file exports nothing at runtime. Its only job is to fail `pnpm typecheck`
 * when the two drift apart.
 *
 * Why it exists: several production bugs came from silent casing and shape drift
 * across this boundary — pagination sent `per_page` while the client read
 * `perPage`, and `/auth/me` sent `created_at` while the client read `createdAt`.
 * Both sides compiled, both test suites passed against hand-written mocks, and
 * the fields simply arrived as `undefined` at runtime. Regenerating the schema
 * (`pnpm api:generate`) now turns that class of drift into a build error.
 *
 * Direction: assertions check that the *wire* type satisfies what client code
 * expects. Client types may legitimately be looser (extra optional fields), but
 * anything the client requires must exist on the wire with a compatible type.
 */
import type { components, paths } from './schema';

import type { AdminMarkRefundedResult, AdminRefundNeededPayment } from '@/lib/api/services/admin';
import type {
  ApiAddressResponse,
  ApiProduct,
  AuthResponse,
  Brand,
  CartItem,
  Category,
  Pagination,
  User,
} from '@/lib/api/types';

type Wire = components['schemas'];

/** Passes only when `T` is exactly `true`. */
type Expect<T extends true> = T;

/** True when every value of `A` is a valid `B`. */
type IsAssignable<A, B> = [A] extends [B] ? true : false;

/** True when `A` and `B` describe the same set of values. */
type IsExactly<A, B> =
  IsAssignable<A, B> extends true ? (IsAssignable<B, A> extends true ? true : false) : false;

// ---------------------------------------------------------------------------
// Pagination — checked in both directions.
//
// This is the shape that actually broke: a rename on either side must fail the
// build rather than silently yield undefined, so the key sets must match
// exactly, not merely be assignable.
// ---------------------------------------------------------------------------
type _PaginationMatches = Expect<IsExactly<Required<Wire['Pagination']>, Pagination>>;

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
type _UserSatisfiesClient = Expect<IsAssignable<Wire['User'], User>>;

// POST /auth/register answers 201 `{ data: User }` (no tokens). A client that
// types it as AuthResponse reads `accessToken` as undefined, so pin both sides.
type _RegisterData = NonNullable<
  NonNullable<
    paths['/api/v1/auth/register']['post']['responses']['201']['content']['application/json']['data']
  >
>;
type _RegisterReturnsUser = Expect<IsAssignable<_RegisterData, User>>;
type _RegisterIsNotAuthResponse = Expect<
  IsAssignable<AuthResponse, _RegisterData> extends true ? false : true
>;

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------
type _ProductListItemSatisfiesClient = Expect<IsAssignable<Wire['ProductListItem'], ApiProduct>>;
type _CategorySatisfiesClient = Expect<IsAssignable<Wire['Category'], Category>>;
type _BrandSatisfiesClient = Expect<IsAssignable<Wire['Brand'], Brand>>;

// ---------------------------------------------------------------------------
// Cart
//
// The client type previously declared an `imageUrl` the server never sent, so
// cart thumbnails silently rendered as null against the real API while looking
// correct under mocks. Asserting in both directions pins the key sets together:
// a field the server drops, or one the client invents, now fails the build.
// ---------------------------------------------------------------------------
type _CartItemMatches = Expect<IsExactly<Required<Wire['CartItem']>, Required<CartItem>>>;

// ---------------------------------------------------------------------------
// Addresses
//
// Address payloads use camelCase on both sides. The API schema does not expose
// the client-side timestamps, so omit those before checking assignability.
// ---------------------------------------------------------------------------
type _AddressSatisfiesClient = Expect<
  IsAssignable<Wire['Address'], Omit<ApiAddressResponse, 'createdAt' | 'updatedAt'>>
>;

// ---------------------------------------------------------------------------
// Admin: payments needing refund
//
// The /admin/refunds page renders the list item and the mark-refunded result
// straight from the wire, so pin the hand-written types to the generated
// response shapes in both directions (field names, optionality and the
// lowercase orderStatus union).
// ---------------------------------------------------------------------------
type _RefundNeededItem = NonNullable<
  paths['/api/v1/admin/payments/refund-needed']['get']['responses']['200']['content']['application/json']['data']
>[number];
type _RefundNeededItemIsSchema = Expect<
  IsExactly<_RefundNeededItem, Wire['AdminRefundNeededPayment']>
>;
type _RefundNeededMatches = Expect<IsExactly<_RefundNeededItem, AdminRefundNeededPayment>>;
type _RefundNeededKeysMatch = Expect<
  IsExactly<Required<_RefundNeededItem>, Required<AdminRefundNeededPayment>>
>;
type _MarkRefundedData = NonNullable<
  paths['/api/v1/admin/payments/{id}/mark-refunded']['post']['responses']['200']['content']['application/json']['data']
>;
type _MarkRefundedMatches = Expect<IsExactly<_MarkRefundedData, AdminMarkRefundedResult>>;

// A named export keeps this a module rather than a global script, and gives the
// file a reason to be imported by the type-only barrel below.
export type ConformanceChecked = true;
