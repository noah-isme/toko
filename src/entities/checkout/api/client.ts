import { z } from 'zod';

import { apiClient, ApiClientError } from '@/lib/api/apiClient';
import { getApiBaseUrl } from '@/shared/config/env';

export const baseURLFromEnv = () => {
  return getApiBaseUrl();
};

type FetchWithCredsOptions<T> = Omit<RequestInit, 'body'> & {
  schema?: z.ZodType<T>;
  body?: unknown;
  requiresAuth?: boolean;
};

export type ApiError = {
  error: {
    code: string;
    message: string;
  };
  status: number;
};

const isFormData = (value: unknown): value is FormData =>
  typeof FormData !== 'undefined' && value instanceof FormData;

/**
 * Thin adapter over `apiClient` that keeps the legacy `ApiError` rejection shape
 * used by the payment hooks and the review page. Auth, tenant header, CSRF and
 * 401 refresh all live in `apiClient`.
 */
export async function fetchWithCreds<T = unknown>(
  path: string,
  options: FetchWithCredsOptions<T> = {},
): Promise<T> {
  const { schema, body, headers, requiresAuth = true, ...rest } = options;
  const requestHeaders = new Headers(headers);
  let requestBody: BodyInit | undefined;

  if (body !== undefined) {
    if (
      typeof body === 'string' ||
      body instanceof Blob ||
      body instanceof ArrayBuffer ||
      isFormData(body)
    ) {
      requestBody = body as BodyInit;
    } else {
      requestBody = JSON.stringify(body);
      if (!requestHeaders.has('Content-Type')) {
        requestHeaders.set('Content-Type', 'application/json');
      }
    }
  }

  const init = { ...rest, body: requestBody, headers: requestHeaders, requiresAuth };

  try {
    // `apiClient` selects its schema overload via `'schema' in options`, so the key
    // must be absent (not undefined) when no schema is given.
    return schema ? await apiClient<T>(path, { ...init, schema }) : await apiClient<T>(path, init);
  } catch (error) {
    if (error instanceof ApiClientError) {
      throw {
        error: { code: error.code, message: error.message },
        status: error.status,
      } satisfies ApiError;
    }
    throw error;
  }
}
