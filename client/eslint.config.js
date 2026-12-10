import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  // Node.js config files (vite.config.js, etc.)
  {
    files: ['vite.config.js', 'vite-plugin-*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.node,
      sourceType: 'module',
    },
  },
  // React context files (allow hook exports)
  {
    files: ['src/contexts/**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
      'react-hooks/set-state-in-effect': 'off', // Data fetching in effects is standard React pattern
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  // React source files
  {
    files: ['src/**/*.{js,jsx}'],
    ignores: ['src/contexts/**'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
      'react-hooks/set-state-in-effect': 'off', // Data fetching in effects is standard React pattern
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  // Plugin client code. Globs are relative to the repo root, where the lint
  // script's second pass runs (plugins sit outside client/). Same rules as the
  // core client, except that destructured JSX component aliases such as
  // `({ icon: Icon }) => <Icon />` count as used: this config has no
  // react/jsx-uses-vars, so no-unused-vars reports them falsely.
  {
    files: ['plugins/void-plugin-mud/client/**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^[A-Z_]' }],
      'react-hooks/set-state-in-effect': 'off', // Data fetching in effects is standard React pattern
      'react-hooks/exhaustive-deps': 'error',
    },
  },
])
