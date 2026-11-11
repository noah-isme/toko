import type {
  AdminMarkRefundedResult,
  AdminRefundNeededListParams,
  AdminRefundNeededPayment,
} from '../types';

import { buildQuery } from './query';

import { apiClient } from '@/lib/api/apiClient';
import type { ApiResponse, PaginatedResponse } from '@/lib/api/types';

export const adminRefundsApi = {
  async getRefundNeededPayments(
    params: AdminRefundNeededListParams = {},
  ): Promise<PaginatedResponse<AdminRefundNeededPayment>> {
    return apiClient<PaginatedResponse<AdminRefundNeededPayment>>(
      `/admin/payments/refund-needed${buildQuery(params)}`,
      { requiresAuth: true },
    );
  },

  /**
   * Manual ops action: flips a refund-needed payment to `REFUNDED`. No provider
   * refund is triggered. `409 NOT_REFUNDABLE` when the payment is no longer in
   * the refund-needed set.
   */
  async markPaymentRefunded(id: string): Promise<AdminMarkRefundedResult> {
    const response = await apiClient<ApiResponse<AdminMarkRefundedResult>>(
      `/admin/payments/${id}/mark-refunded`,
      { method: 'POST', requiresAuth: true },
    );
    return response.data;
  },
};
