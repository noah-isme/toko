import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    // Unit tests always run against MSW, regardless of what the developer's shell
    // exports. Blank values make the app config fall back to the mock API.
    env: {
      NEXT_PUBLIC_API_URL: '',
      NEXT_PUBLIC_API_MOCKING: '',
    },
    environment: 'jsdom',
    pool: 'forks',
    globals: true,
    hookTimeout: 10_000,
    setupFiles: ['./vitest.setup.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**', '.next/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: './coverage',
    },
  },
});
