// Tests never touch the owner's data/: under the node:test runner without VOID_DATA_DIR, server/utils/data-dir.js
// resolves to a fresh temporary directory, so running one test file with `node --test` in a real checkout is safe.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '../../..')
const REPO_DATA = path.join(ROOT, 'data')
const DATA_DIR_MODULE = path.join(ROOT, 'server/utils/data-dir.js')

// DATA_DIR as a fresh process with this environment resolves it
const resolveIn = (env) => {
  const { VOID_DATA_DIR: _data, NODE_TEST_CONTEXT: _context, ...base } = process.env
  return execFileSync(process.execPath, ['-e', `process.stdout.write(require(${JSON.stringify(DATA_DIR_MODULE)}).DATA_DIR)`], {
    env: { ...base, ...env },
    encoding: 'utf8'
  })
}

test('under the test runner without VOID_DATA_DIR, data lives in a temporary directory', () => {
  const dir = resolveIn({ NODE_TEST_CONTEXT: 'child-v8' })
  assert.notEqual(dir, REPO_DATA)
  assert.ok(!dir.startsWith(ROOT + path.sep), `${dir} is inside the checkout`)
})

test('VOID_DATA_DIR still wins, and outside tests the default stays <repo>/data', () => {
  assert.equal(resolveIn({ NODE_TEST_CONTEXT: 'child-v8', VOID_DATA_DIR: '/tmp/void-explicit' }), path.resolve('/tmp/void-explicit'))
  assert.equal(resolveIn({}), REPO_DATA)
})
