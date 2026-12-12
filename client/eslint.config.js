import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

// In-tree plugin clients (relative to the repo root, where the lint script's second pass runs).
// Every plugins/void-plugin-* directory is in-tree: user-installed plugins live in data/plugins/.
const PLUGIN_CLIENT_FILES = ['plugins/void-plugin-*/client/**/*.{js,jsx}'];

// House rules from AGENTS.md, enforced for core and plugin client code.
// Colors come from the theme (CSS variables / Tailwind theme classes), never literals; a
// `var(--x, #fallback)` string is fine. src/theme/themes.js is where literal colors live.
const COLOR_LITERAL = String.raw`/^(?!\s*var\()(.*[\s'"(:,\[])?(#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\()/`;
// Tailwind palette classes (bg-gray-500, text-red-400/20, border-black, bg-white/10) ignore the active theme too.
const PALETTE_CLASS = String.raw`/(^|[\s'"\x60:!])(?:[a-z-]+:)*-?(?:bg|text|border|ring|from|via|to|fill|stroke|divide|outline|shadow|accent|caret|decoration|placeholder)-(?:black|white|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?![\w-])/`;
const PALETTE_MESSAGE = 'Tailwind palette class: use a theme class (bg-background, text-text-secondary, bg-success/10 ...), see docs/THEME.md.';
const COLOR_MESSAGE = 'Hardcoded color: use a theme CSS variable or Tailwind theme class (see docs/THEME.md).';
const POLL_MESSAGE = 'Poll with useVisibleRefetch (src/hooks/useVisibleRefetch.js), or refetch on a server event with useSocketEvent. A clock or animation tick may use startInterval (src/utils/interval.js) with an eslint-disable comment giving the reason.';
const houseRules = {
  'no-alert': 'error',
  'no-restricted-syntax': [
    'error',
    { selector: `Literal[value=${COLOR_LITERAL}]`, message: COLOR_MESSAGE },
    { selector: `TemplateElement[value.raw=${COLOR_LITERAL}]`, message: COLOR_MESSAGE },
    { selector: `Literal[value=${PALETTE_CLASS}]`, message: PALETTE_MESSAGE },
    { selector: `TemplateElement[value.raw=${PALETTE_CLASS}]`, message: PALETTE_MESSAGE },
  ],
  'no-restricted-globals': [
    'error',
    { name: 'setInterval', message: POLL_MESSAGE },
    { name: 'confirm', message: "Use confirm() from src/components/ui (a promise-returning dialog), not the browser's blocking confirm." },
  ],
  'no-restricted-properties': [
    'error',
    { object: 'window', property: 'setInterval', message: POLL_MESSAGE },
    { object: 'window', property: 'confirm', message: 'Use confirm() from src/components/ui.' },
    { object: 'globalThis', property: 'confirm', message: 'Use confirm() from src/components/ui.' },
  ],
};

// Views poll through useVisibleRefetch (visibility-gated, no overlap, abort on unmount, backoff), not
// startInterval directly; hooks and utils may still build on it.
const VIEW_FILES = [
  'src/pages/**/*.{js,jsx}',
  'src/components/**/*.{js,jsx}',
  ...PLUGIN_CLIENT_FILES,
];
const INTERVAL_IMPORT = { regex: '(^|/)utils/interval(\\.js)?$', message: POLL_MESSAGE };
const viewRules = {
  'no-restricted-imports': ['error', { patterns: [INTERVAL_IMPORT] }],
};

// Views call the API through apiJson (src/utils/api.js): object bodies as JSON, the owner key, and the
// server's error message thrown on failure (requireSuccess for routes that answer a failure with a 200).
// Streams, raw-body or FormData uploads, binary downloads and other calls that need the response itself
// keep fetch, with `// eslint-disable-next-line no-restricted-globals -- <reason>`, or import apiFetch
// (the same plain fetch), with `// eslint-disable-next-line no-restricted-imports -- <reason>`.
const FETCH_MESSAGE = 'Call the API through apiJson (src/utils/api.js). For a stream, upload, binary download or other non-JSON call, keep fetch with an eslint-disable-next-line no-restricted-globals comment giving the reason.';
const API_FETCH_IMPORT = {
  regex: '(^|/)utils/api(\\.js)?$',
  importNames: ['apiFetch'],
  message: 'Call the API through apiJson. For a stream, upload, binary download or other non-JSON call, import apiFetch with an eslint-disable-next-line no-restricted-imports comment giving the reason.',
};
const API_VIEW_FILES = ['src/pages/**/*.{js,jsx}', 'src/components/**/*.{js,jsx}'];
const apiViewRules = {
  // Replaces the view rule above (flat config does not merge rule options), so it repeats its pattern.
  'no-restricted-imports': ['error', { patterns: [INTERVAL_IMPORT, API_FETCH_IMPORT] }],
  'no-restricted-globals': [
    ...houseRules['no-restricted-globals'],
    { name: 'fetch', message: FETCH_MESSAGE },
  ],
  'no-restricted-properties': [
    ...houseRules['no-restricted-properties'],
    { object: 'window', property: 'fetch', message: FETCH_MESSAGE },
    { object: 'globalThis', property: 'fetch', message: FETCH_MESSAGE },
  ],
};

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
    files: PLUGIN_CLIENT_FILES,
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
  // House rules (after the configs above so they apply on top)
  {
    files: ['src/**/*.{js,jsx}', ...PLUGIN_CLIENT_FILES],
    ignores: ['src/theme/themes.js'],
    rules: houseRules,
  },
  { files: VIEW_FILES, rules: viewRules },
  { files: API_VIEW_FILES, rules: apiViewRules },
])
