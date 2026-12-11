// ESLint flat config for the Node side (server/ and scripts/). Correctness rules only, no style.
// Run with `npm run lint:server`; ESLint and `globals` are reused from client/node_modules.
const path = require('path')

const fromClient = (name) => require(require.resolve(name, { paths: [path.join(__dirname, 'client')] }))
const globals = fromClient('globals')

const correctness = {
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-dupe-class-members': 'error',
  'no-duplicate-case': 'error',
  'no-func-assign': 'error',
  'no-import-assign': 'error',
  'no-const-assign': 'error',
  'no-class-assign': 'error',
  'no-self-assign': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-negation': 'error',
  'no-invalid-regexp': 'error',
  'no-compare-neg-zero': 'error',
  'no-cond-assign': ['error', 'except-parens'],
  'no-constant-binary-expression': 'error',
  'no-unsafe-optional-chaining': 'error',
  'no-sparse-arrays': 'error',
  'no-obj-calls': 'error',
  'no-new-native-nonconstructor': 'error',
  'no-setter-return': 'error',
  'getter-return': 'error',
  'for-direction': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-unused-vars': ['warn', {
    args: 'none',
    caughtErrors: 'none',
    ignoreRestSiblings: true,
    varsIgnorePattern: '^_'
  }]
}

module.exports = [
  { ignores: ['**/node_modules/**', 'client/**', 'plugins/**', 'data/**', 'coverage/**', 'tests/e2e/**'] },
  {
    files: ['server/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node }
    },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: correctness
  }
]
