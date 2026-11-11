/** Admin refund-needed payment DTOs. */

/**
 * Lowercase order status of a refund-needed payment's order. The backend only
 * lists orders outside the paid lineage (`PAID`..`DELIVERED`).
 */
export type AdminRefundOrderStatus = 'pending_payment' | 'cancelled';

/**
 * Latest payment of an order that is `PAID` while the order is not payable any
 * more (`GET /admin/payments/refund-needed`). Mirrors the generated
 * `AdminRefundNeededPayment` schema; `conformance.ts` pins the two together.
 */
export interface AdminRefundNeededPayment {
  id: string;
  orderId: string;
  orderNumber?: string;
  provider: string;
  amount: number;
  orderStatus: AdminRefundOrderStatus;
  paidAt: string;
  customerEmail?: string;
}

export interface AdminRefundNeededListParams {
  page?: number;
  limit?: number;
}

/** Body of `POST /admin/payments/{id}/mark-refunded` on success. */
export interface AdminMarkRefundedResult {
  id: string;
  orderId: string;
  status: 'refunded';
}
