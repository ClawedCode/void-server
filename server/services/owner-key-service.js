// Owner key: a 256-bit secret in <dataDir>/.owner-key. Holding it is what makes a client the owner.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { registerSecret } = require('../lib/scrub')

const KEY_FILE = '.owner-key'
const KEY_PATTERN = /^[0-9a-f]{64}$/

let keyPath = null
let key = null

const writeNewKey = () => {
  const fresh = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(keyPath, `${fresh}\n`, { mode: 0o600 })
  // mode only applies when the file is created; enforce it on overwrite too.
  fs.chmodSync(keyPath, 0o600)
  return fresh
}

const loadOrCreateKey = (dataDir) => {
  fs.mkdirSync(dataDir, { recursive: true })
  keyPath = path.join(dataDir, KEY_FILE)
  const stored = fs.existsSync(keyPath) ? fs.readFileSync(keyPath, 'utf8').trim() : ''
  if (!KEY_PATTERN.test(stored)) {
    key = writeNewKey()
  } else {
    fs.chmodSync(keyPath, 0o600)
    key = stored
  }
  registerSecret(key) // never printed, streamed or returned in an error
  return key
}

const getKey = () => key

// Constant-time string comparison; false for non-strings or length mismatch.
const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)
}

const verifyKey = (candidate) => key !== null && safeEqual(candidate, key)

const rotateKey = () => {
  if (!keyPath) throw new Error('Owner key not loaded')
  key = writeNewKey()
  registerSecret(key)
  return key
}

module.exports = { loadOrCreateKey, getKey, verifyKey, rotateKey, safeEqual }
