import { describe, expect, it } from 'vitest';

import { ApiClientError } from '@/lib/api/apiClient';
import { normalizeError } from '@/shared/lib/normalizeError';

describe('normalizeError', () => {
  it('reads the message of an ApiClientError', () => {
    expect(normalizeError(new ApiClientError('boom', 'X', 500))).toBe('boom');
  });

  it('reads the message of the legacy { error: { code, message }, status } shape', () => {
    expect(normalizeError({ error: { code: 'X', message: 'legacy boom' }, status: 409 })).toBe(
      'legacy boom',
    );
  });

  it('falls back to the default message for unknown shapes', () => {
    expect(normalizeError({})).toBe('Terjadi kesalahan. Coba lagi.');
  });
});
