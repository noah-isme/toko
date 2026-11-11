import { fixupConfigRules, fixupPluginRules } from '@eslint/compat';
import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import prettierConfig from 'eslint-config-prettier';
import tailwindcss from 'eslint-plugin-tailwindcss';
import globals from 'globals';
import typescript from 'typescript-eslint';

const eslintConfig = [
  {
    name: 'toko/ignores',
    ignores: [
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      // Custom Next distDirs (NEXT_DIST_DIR), e.g. scripts/ci/real-api-e2e.sh.
      '.next-*/**',
      // Generated from openapi.yaml by `pnpm api:generate`.
      'src/lib/api/generated/schema.d.ts',
    ],
  },
  ...fixupConfigRules(nextCoreWebVitals),
  {
    name: 'toko/parser',
    files: ['**/*.{js,jsx,mjs,ts,tsx,mts,cts}'],
    languageOptions: {
      parser: typescript.parser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        project: false,
        sourceType: 'module',
      },
    },
  },
  {
    name: 'toko/typescript',
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parserOptions: {
        project: false,
      },
    },
  },
  {
    name: 'toko/rules',
    files: ['**/*.{js,jsx,mjs,ts,tsx,mts,cts}'],
    plugins: {
      tailwindcss: fixupPluginRules(tailwindcss),
    },
    rules: {
      'import/order': [
        'error',
        {
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
        },
      ],
      'tailwindcss/classnames-order': 'warn',
      'tailwindcss/no-custom-classname': 'off',
      'react-hooks/set-state-in-effect': 'warn',
      // The following react-hooks rules are React Compiler adoption checks
      // shipped by eslint-plugin-react-hooks v7. This project does not enable
      // the React Compiler (no babel-plugin-react-compiler / experimental.reactCompiler),
      // so these rules flag correct, intentional code (manual useMemo, react-hook-form).
      // Re-enable them if/when the compiler is turned on.
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/incompatible-library': 'off',
      // ADR-007: React Query hooks live in src/entities/<domain>/. The legacy
      // src/lib/api/hooks* modules were removed; keep them from coming back.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/lib/api/hooks*'],
              message: 'Import hooks from @/entities/<domain> instead (ADR-007).',
            },
          ],
        },
      ],
    },
  },
  {
    // Service worker sources (ADR-009) run in ServiceWorkerGlobalScope, not
    // the DOM; they are type-checked separately via tsconfig.worker.json.
    name: 'toko/service-worker',
    files: ['src/app/sw.ts', 'src/app/sw-push.ts'],
    languageOptions: {
      globals: globals.serviceworker,
    },
  },
  prettierConfig,
];

export default eslintConfig;
