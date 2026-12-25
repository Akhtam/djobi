import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// The root `typescript` is 6.x only because typescript-eslint can't run on 7. Packages compile with
// their own 7.x.
export default defineConfig(
  globalIgnores([
    '**/dist/',
    'apps/backend/src/db/migrations/',
    'apps/backend/src/pdf/notoSansFonts.ts',
    'apps/extension/src/content/__fixtures__/',
  ]),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['**/*.{ts,tsx,mts}'],
    extends: [tseslint.configs.recommended],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // Not the plugin's whole preset: its other rules are for the React Compiler, which isn't used.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      // A leading underscore marks a value left out on purpose, as in `const { id: _id, ...rest }`.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
);
