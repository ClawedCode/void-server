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
const COLOR_MESSAGE = 'Hardcoded color: use a theme CSS variable or Tailwind theme class (see docs/THEME.md).';
const POLL_MESSAGE = 'Poll with useVisibleRefetch (src/hooks/useVisibleRefetch.js), or refetch on a server event with useSocketEvent. A clock or animation tick may use startInterval (src/utils/interval.js) with an eslint-disable comment giving the reason.';
const houseRules = {
  'no-alert': 'error',
  'no-restricted-syntax': [
    'error',
    { selector: `Literal[value=${COLOR_LITERAL}]`, message: COLOR_MESSAGE },
    { selector: `TemplateElement[value.raw=${COLOR_LITERAL}]`, message: COLOR_MESSAGE },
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
const viewRules = {
  'no-restricted-imports': [
    'error',
    { patterns: [{ regex: '(^|/)utils/interval(\\.js)?$', message: POLL_MESSAGE }] },
  ],
};

// Files that predate the color rule; it reports them as warnings until they move to theme variables.
const LEGACY_COLOR_FILES = [
  'src/components/chat/BranchTreeOverlay.jsx',
  'src/components/audio/MoodAudioTimeline.jsx',
  'src/components/federation/TrustGraph.jsx',
  'src/components/memories/categoryColors.js',
  'src/components/memories/MemoriesTab.jsx',
  'src/components/memories/VisualizationTab.jsx',
  'src/pages/LogsPage.jsx',
];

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
  {
    files: LEGACY_COLOR_FILES,
    rules: { 'no-restricted-syntax': ['warn', ...houseRules['no-restricted-syntax'].slice(1)] },
  },
])
