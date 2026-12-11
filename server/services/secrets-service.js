// Encrypted named-secrets store: data/secrets.json (mode 0600) holds { name, description, createdAt, updatedAt,
// ciphertext } per secret. Values are sealed with the wallet's AES-256-GCM helpers (wallet/encryption.js: a random
// key in data/.secret-key, a fresh salt and IV per value, GCM tag checked on read), so a tampered record fails to
// decrypt instead of yielding garbage. No listing ever includes a value. Every value set or read is registered with
// the scrubber, so it is redacted from logs, errors and prompts.
//
// Core names match NAME; plugins get a namespaced view (createPluginSecrets) whose names are stored as
// "<plugin>/<name>", so a plugin can neither read core secrets nor another plugin's.
const { dataPath } = require('../utils/data-dir')
const { readJson, updateJson } = require('../lib/atomic-json')
const { HttpError } = require('../lib/http-error')
const { registerSecret } = require('../lib/scrub')
const walletEncryption = require('./wallet/encryption')

const NAME = /^[A-Za-z0-9_.-]{1,80}$/
const PLUGIN_NAME = /^void-plugin-[A-Za-z0-9_-]{1,68}$/
const MAX_VALUE_LENGTH = 64 * 1024
const MAX_DESCRIPTION_LENGTH = 200
const EMPTY = { version: 1, secrets: [] }

// A core name, or "<plugin>/<name>" for a plugin's secret.
const isValidName = (name) => {
  if (typeof name !== 'string') return false
  const slash = name.indexOf('/')
  if (slash < 0) return NAME.test(name)
  return PLUGIN_NAME.test(name.slice(0, slash)) && NAME.test(name.slice(slash + 1))
}

const assertName = (name) => {
  if (!isValidName(name)) throw new HttpError(400, 'Secret names use letters, digits, "_", "." and "-" (1-80 characters)')
  return name
}

const assertValue = (value) => {
  if (typeof value !== 'string' || value.length === 0) throw new HttpError(400, 'Secret value must be a non-empty string')
  if (value.length > MAX_VALUE_LENGTH) throw new HttpError(400, `Secret value must be at most ${MAX_VALUE_LENGTH} characters`)
  return value
}

const assertDescription = (description) => {
  if (description === undefined || description === null) return description
  if (typeof description !== 'string' || description.length > MAX_DESCRIPTION_LENGTH) {
    throw new HttpError(400, `Description must be text of at most ${MAX_DESCRIPTION_LENGTH} characters`)
  }
  return description
}

const metadata = ({ name, description, createdAt, updatedAt }) => ({ name, description: description || '', createdAt, updatedAt })

const createSecretsService = ({ file = dataPath('secrets.json'), encryption = walletEncryption } = {}) => {
  const load = async () => {
    const data = await readJson(file, EMPTY)
    return Array.isArray(data?.secrets) ? data.secrets : []
  }
  const find = async (name) => (await load()).find(s => s.name === name)
  const save = (fn) => updateJson(file, EMPTY, data => fn(Array.isArray(data?.secrets) ? data.secrets : []), { mode: 0o600 })

  const list = async () => (await load()).map(metadata).sort((a, b) => a.name.localeCompare(b.name))

  const get = async (name) => {
    const record = await find(assertName(name))
    if (!record) return null
    // GCM authentication fails for a tampered or foreign record: say so instead of returning anything.
    const value = await Promise.resolve(record.ciphertext).then(encryption.decrypt).catch(() => {
      throw new HttpError(500, `Secret "${name}" could not be decrypted (tampered or wrong key)`)
    })
    registerSecret(value)
    return value
  }

  const set = async (name, value, { description } = {}) => {
    assertName(name)
    assertValue(value)
    assertDescription(description)
    registerSecret(value)
    const ciphertext = encryption.encrypt(value)
    const now = new Date().toISOString()
    let saved = null
    await save(secrets => {
      const existing = secrets.find(s => s.name === name)
      saved = {
        name,
        description: description ?? existing?.description ?? '',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ciphertext
      }
      return { version: 1, secrets: [...secrets.filter(s => s.name !== name), saved] }
    })
    return metadata(saved)
  }

  const remove = async (name) => {
    assertName(name)
    let removed = false
    await save(secrets => {
      removed = secrets.some(s => s.name === name)
      return { version: 1, secrets: secrets.filter(s => s.name !== name) }
    })
    return removed
  }

  return { file, list, get, set, delete: remove }
}

// ctx.services.secrets for a plugin with the "secrets" capability: names are plain (no "/") and stored as
// "<plugin>/<name>". set and delete are audited under the plugin's name (never the value).
const createPluginSecrets = (service, pluginName, { audit = require('./audit-log') } = {}) => {
  if (!PLUGIN_NAME.test(pluginName)) throw new Error(`Invalid plugin name for secrets: ${pluginName}`)
  const prefix = `${pluginName}/`
  const actor = { auditActor: { type: 'plugin', label: pluginName } }
  const qualify = (name) => {
    if (typeof name !== 'string' || !NAME.test(name)) throw new HttpError(400, 'Secret names use letters, digits, "_", "." and "-" (1-80 characters)')
    return prefix + name
  }
  const local = (meta) => ({ ...meta, name: meta.name.slice(prefix.length) })

  return {
    get: async (name) => service.get(qualify(name)),
    set: async (name, value, options) => {
      const meta = await service.set(qualify(name), value, options)
      await audit.record(actor, 'secret.set', meta.name)
      return local(meta)
    },
    delete: async (name) => {
      const removed = await service.delete(qualify(name))
      if (removed) await audit.record(actor, 'secret.delete', prefix + name)
      return removed
    },
    list: async () => (await service.list()).filter(m => m.name.startsWith(prefix)).map(local)
  }
}

const defaultService = createSecretsService()

module.exports = {
  createSecretsService,
  createPluginSecrets,
  isValidName,
  list: defaultService.list,
  get: defaultService.get,
  set: defaultService.set,
  delete: defaultService.delete,
  MAX_VALUE_LENGTH,
  MAX_DESCRIPTION_LENGTH
}
