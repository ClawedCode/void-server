// MCP config and key store: off by default, key created 0600 on first enable, rotatable.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createMcpStore } = require('../../server/services/mcp/store')

const tmpStore = () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-store-')), 'mcp')
  return { dir, store: createMcpStore({ dir }) }
}
const modeOf = (file) => fs.statSync(file).mode & 0o777

test('MCP is disabled by default, without write access and without a key', () => {
  const { dir, store } = tmpStore()
  assert.deepEqual(store.readConfigSync(), { enabled: false, allowWrite: false })
  assert.equal(store.hasKey(), false)
  assert.equal(store.verifyKey('anything'), false)
  assert.equal(fs.existsSync(dir), false, 'reading never creates files')
})

test('a hand-edited config only enables MCP with a literal true', async () => {
  const { dir, store } = tmpStore()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ enabled: 'yes', allowWrite: 1 }))
  assert.deepEqual(store.readConfigSync(), { enabled: false, allowWrite: false })
})

test('first enable writes config.json and creates a 32-byte key with mode 0600', async () => {
  const { dir, store } = tmpStore()
  const { config, key } = await store.updateConfig({ enabled: true })
  assert.deepEqual(config, { enabled: true, allowWrite: false })
  assert.match(key, /^[0-9a-f]{64}$/)
  assert.equal(fs.readFileSync(path.join(dir, '.key'), 'utf8').trim(), key)
  assert.equal(modeOf(path.join(dir, '.key')), 0o600)
  assert.equal(modeOf(dir), 0o700)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).enabled, true)
  assert.equal(store.verifyKey(key), true)
  assert.equal(store.verifyKey(key.slice(1)), false)
  assert.equal(store.verifyKey(undefined), false)
})

test('later updates keep the existing key and do not return it', async () => {
  const { store } = tmpStore()
  const { key } = await store.updateConfig({ enabled: true })
  const second = await store.updateConfig({ allowWrite: true })
  assert.deepEqual(second.config, { enabled: true, allowWrite: true })
  assert.equal(second.key, undefined)
  const third = await store.updateConfig({ enabled: false })
  assert.equal(third.key, undefined)
  await store.updateConfig({ enabled: true })
  assert.equal(store.verifyKey(key), true)
})

test('updates ignore unknown fields and non-boolean values', async () => {
  const { dir, store } = tmpStore()
  await store.updateConfig({ enabled: 'true', allowWrite: true, extra: 1 })
  assert.deepEqual(store.readConfigSync(), { enabled: false, allowWrite: true })
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).extra, undefined)
})

test('rotation replaces the key, keeps mode 0600 and invalidates the old one', async () => {
  const { dir, store } = tmpStore()
  const { key: first } = await store.updateConfig({ enabled: true })
  fs.chmodSync(path.join(dir, '.key'), 0o644)
  const second = store.rotateKey()
  assert.match(second, /^[0-9a-f]{64}$/)
  assert.notEqual(second, first)
  assert.equal(modeOf(path.join(dir, '.key')), 0o600)
  assert.equal(store.verifyKey(first), false)
  assert.equal(store.verifyKey(second), true)
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')), [])
})

test('a malformed key file never matches', async () => {
  const { dir, store } = tmpStore()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.key'), 'short\n')
  assert.equal(store.verifyKey('short'), false)
  assert.equal(store.hasKey(), false)
})
