// Values the process knows to be secret are registered with the scrubber as they are loaded.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-registration-'))
process.env.VOID_DATA_DIR = dataDir

const { scrub } = require('../../server/lib/scrub')
const encryption = require('../../server/services/wallet/encryption')
const store = require('../../server/services/ai/config-store')

// Same layout as wallet/encryption.js (salt | iv | tag | ciphertext), built here so nothing registers it.
const sealOutOfBand = (text) => {
  const salt = crypto.randomBytes(64)
  const iv = crypto.randomBytes(16)
  const key = crypto.pbkdf2Sync(encryption.loadOrCreateKey(), salt, 100000, 32, 'sha256')
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return Buffer.concat([salt, iv, cipher.getAuthTag(), body]).toString('base64')
}

test('wallet plaintexts are registered when encrypted', () => {
  encryption.encrypt('first wallet value 12345')
  assert.equal(scrub('x first wallet value 12345 y'), 'x [redacted:secret] y')
})

test('wallet plaintexts decrypted from disk are registered on read', () => {
  const other = 'second wallet value 67890'
  const blob = sealOutOfBand(other)
  assert.equal(scrub(other), other)
  assert.equal(encryption.decrypt(blob), other)
  assert.equal(scrub(other), '[redacted:secret]')
})

test('AI provider API keys are registered when the config loads', () => {
  const apiKey = `provider-key-${'h6'.repeat(12)}`
  fs.writeFileSync(path.join(dataDir, 'ai-providers.json'), JSON.stringify({
    version: 2,
    presets: { mine: { name: 'Mine', harness: 'direct', backend: 'openai-api', enabled: false, models: {}, settings: {}, endpoint: null, apiKey } },
    assignments: {},
    runtimes: {}
  }))
  assert.equal(scrub(apiKey), apiKey)
  store.loadAiConfig()
  assert.equal(scrub(`key ${apiKey}`), 'key [redacted:secret]')
})
