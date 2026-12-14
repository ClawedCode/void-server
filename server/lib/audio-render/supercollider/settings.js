// SuperCollider render settings, data/audio/supercollider.json (docs/DATA.md):
//   { mode: 'docker' | 'native', sclang: <absolute path> | null, scsynth: <absolute path> | null, nativeSince }
// docker (the default) renders in the sandbox image; native runs an installed sclang/scsynth with the
// server's own permissions, so it is an explicit choice (nativeSince records when it was made) and only
// runs code the owner wrote or saved (see ./index.js).
const fs = require('fs')
const path = require('path')
const { HttpError } = require('../../http-error')
const { readJson, writeJsonAtomic } = require('../../atomic-json')
const { dataPath } = require('../../../utils/data-dir')

const MODES = ['docker', 'native']
const DEFAULTS = Object.freeze({ mode: 'docker', sclang: null, scsynth: null, nativeSince: null })
const FIELDS = new Set(['mode', 'sclang', 'scsynth'])

const bad = (message) => new HttpError(400, message)

// A configured program: null (look on PATH), or an absolute path to an existing file
const programPath = (value, name) => {
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw bad(`${name} must be an absolute path, or null to look on PATH`)
  if (!fs.existsSync(value) || !fs.statSync(value).isFile()) throw bad(`${name}: no file at that path`)
  return value
}

const createSettingsStore = ({ file = dataPath('audio', 'supercollider.json'), now = () => new Date().toISOString() } = {}) => {
  const read = async () => ({ ...DEFAULTS, ...(await readJson(file, {})) })

  // A partial update { mode?, sclang?, scsynth? } -> the saved settings
  const update = async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Settings must be a JSON object')
    const unknown = Object.keys(input).filter(key => !FIELDS.has(key))
    if (unknown.length) throw bad(`Unknown field(s): ${unknown.join(', ')}`)
    const current = await read()
    const next = { ...current }
    if (input.mode !== undefined) {
      if (!MODES.includes(input.mode)) throw bad(`mode must be one of ${MODES.join(', ')}`)
      next.mode = input.mode
      next.nativeSince = input.mode === 'native' ? (current.mode === 'native' ? current.nativeSince : now()) : null
    }
    if (input.sclang !== undefined) next.sclang = programPath(input.sclang, 'sclang')
    if (input.scsynth !== undefined) next.scsynth = programPath(input.scsynth, 'scsynth')
    await writeJsonAtomic(file, next)
    return next
  }

  return { read, update, file }
}

module.exports = { createSettingsStore, MODES, DEFAULTS }
