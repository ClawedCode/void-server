// Dictation settings, data/speech/settings.json (docs/DATA.md):
//   { mode: 'docker' | 'native', whisper: <absolute path> | null, model: <model id>, language: 'auto' | <code>, nativeSince }
// docker (the default) transcribes in the sandbox image; native runs the owner's own whisper-cli with the
// server's permissions, an explicit choice (nativeSince records when it was made).
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { HttpError } = require('../http-error')
const { readJson, writeJsonAtomic } = require('../atomic-json')
const { dataPath } = require('../../utils/data-dir')
const { modelById, DEFAULT_MODEL } = require('./models')

const MODES = ['docker', 'native']
const PROGRAM = 'whisper-cli'
const DEFAULTS = Object.freeze({ mode: 'docker', whisper: null, model: DEFAULT_MODEL, language: 'auto', nativeSince: null })
const FIELDS = new Set(['mode', 'whisper', 'model', 'language'])
const PROBE_TIMEOUT_MS = 10000
// whisper.cpp language codes are two letters (three for a few, such as haw and yue)
const LANGUAGE = /^(auto|[a-z]{2,3})$/

const bad = (message) => new HttpError(400, message)

// `whisper-cli --version` -> what it printed, or '' when it did not run. A minimal environment, like a transcription.
const probeVersion = (file) => new Promise((resolve) => {
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: os.homedir(), LANG: 'C.UTF-8' }
  execFile(file, ['--version'], { timeout: PROBE_TIMEOUT_MS, windowsHide: true, env }, (err, stdout, stderr) =>
    resolve(err && err.killed ? '' : `${stdout || ''}${stderr || ''}`))
})

// The version a whisper-cli printed for --version ("whisper.cpp version: 1.9.6"), or null
const parseVersion = (printed) => /whisper\.cpp version:\s*(\d+\.\d+(?:\.\d+)?)/i.exec(printed || '')?.[1] || null

/**
 * The configured program: null (look on PATH), or the absolute path of an executable named whisper-cli that
 * answers --version as whisper.cpp's does. Anything else is refused, so the setting cannot point at a shell.
 */
const programPath = async (value, probe) => {
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw bad(`${PROGRAM} must be an absolute path, or null to look on PATH`)
  if (path.basename(value) !== PROGRAM) throw bad(`The path must name the ${PROGRAM} program (…/${PROGRAM})`)
  if (!fs.existsSync(value) || !fs.statSync(value).isFile()) throw bad(`${PROGRAM}: no file at that path`)
  if (!(await fs.promises.access(value, fs.constants.X_OK).then(() => true, () => false))) throw bad(`${PROGRAM}: that file is not executable`)
  if (!parseVersion(await probe(value))) throw bad(`${PROGRAM}: that program does not answer --version as whisper.cpp's does`)
  return value
}

const createSettingsStore = ({ file = dataPath('speech', 'settings.json'), now = () => new Date().toISOString(), probe = probeVersion } = {}) => {
  const read = async () => ({ ...DEFAULTS, ...(await readJson(file, {})) })

  // A partial update { mode?, whisper?, model?, language? } -> the saved settings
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
    if (input.model !== undefined) next.model = modelById(input.model).id
    if (input.language !== undefined) {
      if (typeof input.language !== 'string' || !LANGUAGE.test(input.language)) throw bad('language must be auto or a language code such as en or de')
      next.language = input.language
    }
    if (input.whisper !== undefined) next.whisper = await programPath(input.whisper, probe)
    await writeJsonAtomic(file, next)
    return next
  }

  return { read, update, file }
}

module.exports = { createSettingsStore, probeVersion, parseVersion, PROGRAM }
