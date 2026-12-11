// MCP settings in <dataDir>/mcp/: config.json ({ enabled, allowWrite }, both off unless literally true) and
// .key, the 256-bit bearer key HTTP clients present. The key is created (0600, directory 0700) the first time
// MCP is enabled and can be rotated; it is registered with the scrubber whenever it is read or written.
// Reads are synchronous and never create files, so the owner gate can check a request without I/O side effects.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { dataPath } = require('../../utils/data-dir')
const { readJsonSync, updateJson } = require('../../lib/atomic-json')
const { registerSecret } = require('../../lib/scrub')
const { safeEqual } = require('../owner-key-service')

const KEY_PATTERN = /^[0-9a-f]{64}$/
const DEFAULTS = { enabled: false, allowWrite: false }

const normalize = (raw) => ({
  enabled: raw?.enabled === true,
  allowWrite: raw?.allowWrite === true
})

const createMcpStore = ({ dir = dataPath('mcp') } = {}) => {
  const configFile = path.join(dir, 'config.json')
  const keyFile = path.join(dir, '.key')

  const ensureDir = () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
  }

  const readConfigSync = () => normalize(readJsonSync(configFile, DEFAULTS))

  // The stored key, or null when missing or malformed (a malformed key never authenticates).
  const readKeySync = () => {
    if (!fs.existsSync(keyFile)) return null
    const stored = fs.readFileSync(keyFile, 'utf8').trim()
    if (!KEY_PATTERN.test(stored)) return null
    registerSecret(stored)
    return stored
  }

  // Temp file + rename, so a reader never sees a half-written key.
  const writeKey = () => {
    ensureDir()
    const key = crypto.randomBytes(32).toString('hex')
    registerSecret(key)
    const tmp = `${keyFile}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${key}\n`, { mode: 0o600 })
    fs.chmodSync(tmp, 0o600) // the mode option is masked by umask
    fs.renameSync(tmp, keyFile)
    return key
  }

  const hasKey = () => readKeySync() !== null
  const verifyKey = (candidate) => {
    const key = readKeySync()
    return key !== null && safeEqual(candidate, key)
  }
  const rotateKey = () => writeKey()

  // Applies boolean fields from patch. Returns { config } plus { key } when this call created the key
  // (first enable), which is the only time the caller sees it without rotating.
  const updateConfig = async (patch = {}) => {
    ensureDir()
    const next = await updateJson(configFile, DEFAULTS, (current) => {
      const merged = normalize(current)
      for (const field of Object.keys(DEFAULTS)) {
        if (typeof patch[field] === 'boolean') merged[field] = patch[field]
      }
      return { ...merged, updatedAt: new Date().toISOString() }
    }, { mode: 0o600 })
    const config = normalize(next)
    const key = config.enabled && !hasKey() ? writeKey() : undefined
    return key ? { config, key } : { config }
  }

  return { readConfigSync, updateConfig, hasKey, verifyKey, rotateKey }
}

module.exports = { createMcpStore, ...createMcpStore() }
