// SuperCollider render settings, data/audio/supercollider.json (docs/DATA.md):
//   { mode: 'docker' | 'native', sclang: <absolute path> | null, scsynth: <absolute path> | null, nativeSince }
// docker (the default) renders in the sandbox image; native runs an installed sclang/scsynth with the
// server's own permissions, so it is an explicit choice (nativeSince records when it was made) and only
// runs code the owner wrote or saved (see ./index.js).
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { HttpError } = require('../../http-error')
const { readJson, writeJsonAtomic } = require('../../atomic-json')
const { dataPath } = require('../../../utils/data-dir')

const MODES = ['docker', 'native']
const DEFAULTS = Object.freeze({ mode: 'docker', sclang: null, scsynth: null, nativeSince: null })
const FIELDS = new Set(['mode', 'sclang', 'scsynth'])

const bad = (message) => new HttpError(400, message)
const PROBE_TIMEOUT_MS = 10000

// `<program> -v` -> what it printed (stdout and stderr), or '' when it did not run. Run with a minimal
// environment, like a render.
const probeVersion = (file) => new Promise((resolve) => {
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: os.homedir(), LANG: 'C.UTF-8', QT_QPA_PLATFORM: 'offscreen' }
  execFile(file, ['-v'], { timeout: PROBE_TIMEOUT_MS, windowsHide: true, env }, (err, stdout, stderr) =>
    resolve(err && err.killed ? '' : `${stdout || ''}${stderr || ''}`))
})

/**
 * A configured program: null (look on PATH), or the absolute path of an executable file named sclang or
 * scsynth (the name asked for) that answers `-v` with that name and a version, as SuperCollider's do
 * ("sclang 3.13.0 (Built from ...)"). Anything else is refused, so the setting cannot point at a shell.
 */
const programPath = async (value, name, probe) => {
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw bad(`${name} must be an absolute path, or null to look on PATH`)
  if (path.basename(value) !== name) throw bad(`${name}: the path must name the ${name} program (…/${name})`)
  if (!fs.existsSync(value) || !fs.statSync(value).isFile()) throw bad(`${name}: no file at that path`)
  if (!(await fs.promises.access(value, fs.constants.X_OK).then(() => true, () => false))) throw bad(`${name}: that file is not executable`)
  const printed = await probe(value)
  if (!new RegExp(`^${name} \\d+\\.\\d+`, 'm').test(printed)) throw bad(`${name}: that program does not answer -v as SuperCollider's ${name} does`)
  return value
}

const createSettingsStore = ({ file = dataPath('audio', 'supercollider.json'), now = () => new Date().toISOString(), probe = probeVersion } = {}) => {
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
    if (input.sclang !== undefined) next.sclang = await programPath(input.sclang, 'sclang', probe)
    if (input.scsynth !== undefined) next.scsynth = await programPath(input.scsynth, 'scsynth', probe)
    await writeJsonAtomic(file, next)
    return next
  }

  return { read, update, file }
}

module.exports = { createSettingsStore, probeVersion, MODES, DEFAULTS }
