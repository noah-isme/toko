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

import type {
  AdminMarkRefundedResult,
  AdminPermission,
  AdminRefundNeededPayment,
  RoleDefinition,
  StaffMember,
  StaffRole,
} from '@/entities/admin/types';
import type { AlertSubscription } from '@/entities/alerts/types';
import type { CheckoutPayload } from '@/entities/checkout/schemas';
import type {
  ApiAddressResponse,
  ApiUpdateAddressRequest,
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

// The client's role/permission vocabularies must match the documented enums
// exactly, so a role or permission added on either side fails the build.
type _StaffRoleMatches = Expect<IsExactly<Wire['Role'], StaffRole>>;
type _PermissionMatches = Expect<IsExactly<Wire['Permission'], AdminPermission>>;
type _StaffMemberMatches = Expect<IsExactly<Required<Wire['StaffMember']>, StaffMember>>;
type _RoleDefinitionMatches = Expect<IsExactly<Wire['RoleDefinition'], RoleDefinition>>;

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

// `PATCH /users/me/addresses/{addressID}` is a true partial update (`AddressPatchRequest`,
// every property optional, clearable fields nullable). Pin the body to that schema
// and require what the client sends to be assignable to it.
type _AddressPatchBody =
  paths['/api/v1/users/me/addresses/{addressID}']['patch']['requestBody']['content']['application/json'];
type _AddressPatchBodyIsSchema = Expect<IsExactly<_AddressPatchBody, Wire['AddressPatchRequest']>>;
type _AddressPatchSatisfiesWire = Expect<
  IsAssignable<ApiUpdateAddressRequest, Wire['AddressPatchRequest']>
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

// ---------------------------------------------------------------------------
// Product alerts
//
// The wire payload is camelCase and parsed as-is (no mapper), so the key sets
// must match exactly: a renamed field would otherwise parse to a zod error or
// silently fall back.
// ---------------------------------------------------------------------------
type _AlertSubscriptionMatches = Expect<IsExactly<Wire['AlertSubscription'], AlertSubscription>>;

// ---------------------------------------------------------------------------
// Checkout request
//
// `POST /checkout` and `POST /checkout/draft` share `CheckoutRequest`. The
// server prices shipping itself, so `shippingCost` is optional on the wire (an
// assertion that answers 409 SHIPPING_COST_CHANGED on mismatch); a client that
// made it required again, or renamed a field, must fail the build. Both request
// bodies are pinned to the client payload in both directions.
// ---------------------------------------------------------------------------
type _CheckoutBody =
  paths['/api/v1/checkout']['post']['requestBody']['content']['application/json'];
type _CheckoutDraftBody =
  paths['/api/v1/checkout/draft']['post']['requestBody']['content']['application/json'];
type _CheckoutRequestMatches = Expect<IsExactly<Wire['CheckoutRequest'], CheckoutPayload>>;
type _CheckoutBodyIsRequest = Expect<IsExactly<_CheckoutBody, Wire['CheckoutRequest']>>;
type _CheckoutDraftBodyIsRequest = Expect<IsExactly<_CheckoutDraftBody, Wire['CheckoutRequest']>>;
type _CheckoutKeysMatch = Expect<IsExactly<keyof Wire['CheckoutRequest'], keyof CheckoutPayload>>;
// The draft response (`DraftOutput`) has no schema in openapi.yaml yet (its 201
// declares no content), so it cannot be pinned here; `OrderDraftSchema` parses
// it at runtime and the mocks build it in `src/mocks/checkoutPricing.ts`.

// A named export keeps this a module rather than a global script, and gives the
// file a reason to be imported by the type-only barrel below.
export type ConformanceChecked = true;
