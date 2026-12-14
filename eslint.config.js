// ESLint flat config for the Node side (server/, scripts/, tests/unit/, in-tree plugin servers and the
// workspace packages in packages/), plus the plain browser scripts in-tree plugins serve from assets/.
// Correctness rules only, no style.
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

// Commands run through execFile/spawn with argument arrays (server/services/pm2-service.js shows the
// pattern); a shell command built from a template string is how injection bugs start.
const noShellCommands = ['error',
  { selector: "CallExpression[callee.name=/^exec(Sync)?$/][arguments.0.type='TemplateLiteral']", message: 'No shell commands from template strings: use execFile/spawn with an argument array.' },
  { selector: "CallExpression[callee.property.name=/^exec(Sync)?$/][callee.object.name=/child_?process|^cp$/i]", message: 'No child_process.exec: use execFile/spawn with an argument array.' },
  { selector: "Property[key.name='shell'][value.value=true]", message: 'No shell: true: pass an argument array without a shell.' }
]

module.exports = [
  { ignores: ['**/node_modules/**', 'client/**', 'data/**', 'coverage/**', 'tests/e2e/**'] },
  {
    files: ['server/**/*.js', 'scripts/**/*.js', 'tests/unit/**/*.js', 'plugins/void-plugin-*/server/**/*.js', 'plugins/void-plugin-*/tests/**/*.js', 'packages/*/src/**/*.js', 'packages/*/tests/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node }
    },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { ...correctness, 'no-restricted-syntax': noShellCommands }
  },
  // Plain browser scripts a plugin serves itself from assets/ (outside the client bundle)
  {
    files: ['plugins/void-plugin-livecode/assets/**/*.js'],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: 'script',
      globals: { ...globals.browser }
    },
    rules: correctness
  }
]
