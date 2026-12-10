const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadOrCreateKey, getKey, verifyKey, rotateKey } = require('../../server/services/owner-key-service')

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-'))

test('loadOrCreateKey persists 64-hex key with 0600', () => {
  const dir = tempDir()
  const key = loadOrCreateKey(dir)
  assert.match(key, /^[0-9a-f]{64}$/)
  const file = path.join(dir, '.owner-key')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(fs.readFileSync(file, 'utf8').trim(), key)
  assert.equal(loadOrCreateKey(dir), key)
  assert.equal(getKey(), key)
})

test('loadOrCreateKey creates a missing data dir', () => {
  const dir = path.join(tempDir(), 'nested', 'data')
  assert.match(loadOrCreateKey(dir), /^[0-9a-f]{64}$/)
})

test('loadOrCreateKey replaces a corrupt key file', () => {
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, '.owner-key'), 'not-a-key\n', { mode: 0o644 })
  const key = loadOrCreateKey(dir)
  assert.match(key, /^[0-9a-f]{64}$/)
  assert.equal(fs.statSync(path.join(dir, '.owner-key')).mode & 0o777, 0o600)
})

test('verifyKey accepts the current key', () => {
  loadOrCreateKey(tempDir())
  assert.equal(verifyKey(getKey()), true)
})

test('verifyKey rejects wrong, empty, non-string', () => {
  loadOrCreateKey(tempDir())
  const key = getKey()
  const wrong = (key[0] === 'a' ? 'b' : 'a') + key.slice(1)
  for (const bad of [wrong, '', key.slice(1), key + '0', null, undefined, 42, {}, [key], Buffer.from(key)]) {
    assert.equal(verifyKey(bad), false, `expected rejection for ${String(bad)}`)
  }
})

test('rotated key is rejected', () => {
  const dir = tempDir()
  loadOrCreateKey(dir)
  const old = getKey()
  const fresh = rotateKey()
  assert.equal(verifyKey(old), false)
  assert.equal(verifyKey(fresh), true)
  assert.notEqual(fresh, old)
  assert.equal(fs.readFileSync(path.join(dir, '.owner-key'), 'utf8').trim(), fresh)
  assert.equal(fs.statSync(path.join(dir, '.owner-key')).mode & 0o777, 0o600)
  assert.equal(loadOrCreateKey(dir), fresh)
})
