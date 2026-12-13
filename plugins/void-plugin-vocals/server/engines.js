// Text-to-speech engines and the one wrapper that runs them.
//
// Every engine runs through execFile with an absolute program path (found on PATH, never a shell lookup), an
// argument array and shell: false, with a timeout, so nothing is ever read as shell syntax. The text never
// goes on the command line: macOS `say` and espeak read it from a temp file (0600, removed afterwards), piper
// from stdin. Every other argument is either fixed, a temp path we made (absolute, so never option-like) or a
// voice that must appear in the engine's own voice list; say takes it as one `--voice=<name>` token and
// espeak as the argument after -v (its ids are language codes that cannot start with a dash).
// A missing engine is reported with a reason; nothing here ever installs anything.
const childProcess = require('child_process')
const fs = require('fs')
const fsp = require('fs').promises
const os = require('os')
const path = require('path')
const { bad, failed, unavailable } = require('./errors')

const LIMITS = Object.freeze({
  text: 1000,
  listTimeoutMs: 10000,
  synthTimeoutMs: 60000,
  outputBytes: 50 * 1024 * 1024
})
const MAX_BUFFER = 4 * 1024 * 1024
const VOICE_TTL_MS = 10 * 60 * 1000
const CONTROL = /[\u0000-\u001f\u007f]/ // eslint-disable-line no-control-regex

// run(file, args, { timeout, input }) -> { ok, code, stdout, stderr }; rejects only for bad input. `input`
// is written to the program's stdin; without it stdin is closed at once.
const createRunner = ({ execFile = childProcess.execFile } = {}) => (file, args, options = {}) => new Promise((resolve, reject) => {
  if (typeof file !== 'string' || !path.isAbsolute(file) || CONTROL.test(file)) return reject(new Error('the program must be an absolute path'))
  if (!Array.isArray(args) || !args.every(a => typeof a === 'string')) return reject(new Error('arguments must be an argument array of strings'))
  if (options.shell) return reject(new Error('engines never run in a shell'))
  const { timeout = LIMITS.listTimeoutMs, input } = options
  const child = execFile(file, args, { timeout, maxBuffer: MAX_BUFFER, windowsHide: true, shell: false }, (error, stdout, stderr) => {
    const code = !error ? 0 : error.killed ? 'ETIMEDOUT' : (error.code ?? 1)
    resolve({ ok: !error, code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
  })
  // A program that exits without reading its stdin closes the pipe and the write fails with EPIPE; its exit,
  // reported through the callback above, is the result, so the stream error is not an error of its own
  child.stdin?.on('error', () => {})
  child.stdin?.end(input ?? '')
})

// The absolute path of an executable file `name` in an absolute PATH directory, or null (no shell, no `which`)
const which = (name) => (process.env.PATH || '').split(path.delimiter)
  .filter(dir => path.isAbsolute(dir))
  .map(dir => path.join(dir, name))
  .find((file) => {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    return Boolean(stat?.isFile() && (stat.mode & 0o111))
  }) || null

const isFile = (file) => Boolean(fs.statSync(file, { throwIfNoEntry: false })?.isFile())

// ---- voice lists ----

const SAY_LINE = /^(.+?)\s+([a-z]{2,3}_[A-Za-z0-9]+)\s+#/
const ESPEAK_LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/
const usableName = (name) => name.length <= 100 && !name.startsWith('-') && !CONTROL.test(name)

// `say -v ?`: "Name   en_US    # sample sentence"; names may hold spaces and parentheses
const parseSayVoices = (text) => text.split('\n').flatMap((line) => {
  const match = SAY_LINE.exec(line)
  const name = match?.[1].trim()
  return match && usableName(name) ? [{ id: name, name, language: match[2] }] : []
})

// `espeak-ng --voices`: "Pty Language Age/Gender VoiceName File Other"; one voice per language (the first,
// highest priority), leaving out variants and mbrola voices (they need extra packages)
const parseEspeakVoices = (text) => {
  const seen = new Set()
  return text.split('\n').slice(1).flatMap((line) => {
    const [, language, , name, file] = line.trim().split(/\s+/)
    if (!language || !ESPEAK_LANGUAGE.test(language) || !file || file.startsWith('mb/') || file.startsWith('!v/') || seen.has(language)) return []
    seen.add(language)
    return [{ id: language, name: name.replace(/_/g, ' '), language }]
  })
}

const cleanText = (text) => {
  if (typeof text !== 'string') throw bad('text must be a string')
  const clean = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim() // eslint-disable-line no-control-regex
  if (!clean) throw bad('text is empty')
  if (clean.length > LIMITS.text) throw bad(`text is longer than ${LIMITS.text} characters`)
  return clean
}

// ---- engines ----

const ENGINES = [
  {
    id: 'say',
    label: 'macOS say',
    binaries: ['say'],
    platforms: ['darwin'],
    missing: 'say was not found on PATH',
    listArgs: ['-v', '?'],
    parseVoices: parseSayVoices,
    args: ({ voice, textFile, outFile }) => [`--voice=${voice}`, '--file-format=WAVE', '--data-format=LEI16@22050', `--output-file=${outFile}`, `--input-file=${textFile}`]
  },
  {
    id: 'espeak',
    label: 'eSpeak NG',
    binaries: ['espeak-ng', 'espeak'],
    missing: 'espeak-ng (or espeak) is not installed; install it with your system package manager to use it',
    listArgs: ['--voices'],
    parseVoices: parseEspeakVoices,
    args: ({ voice, textFile, outFile }) => ['-v', voice, '-w', outFile, '-f', textFile]
  },
  {
    id: 'piper',
    label: 'Piper',
    binaries: ['piper'],
    missing: 'piper is not installed; install it and set the path to a voice model (.onnx) to use it',
    stdin: true,
    args: ({ model, outFile }) => ['--model', model, '--output_file', outFile]
  }
]

const firstLine = (text) => String(text).trim().split('\n')[0].slice(0, 200)

function createEngines ({ run = createRunner(), platform = process.platform, which: find = which, isFile: fileExists = isFile, getSettings, tmpRoot = os.tmpdir() }) {
  const voiceCache = new Map()

  // -> { engine, available, reason, binary, model }
  const status = async (engine) => {
    const out = { engine, available: false, reason: null, binary: null, model: null }
    if (engine.platforms && !engine.platforms.includes(platform)) return { ...out, reason: `${engine.label} is only available on macOS` }
    out.binary = engine.binaries.map(name => find(name)).find(Boolean) || null
    if (!out.binary) return { ...out, reason: engine.missing }
    if (engine.id === 'piper') {
      const { piperModel } = await getSettings()
      if (!piperModel) return { ...out, reason: 'Set the path to a piper voice model (.onnx) in the settings below' }
      if (!fileExists(piperModel)) return { ...out, reason: 'The configured piper voice model was not found' }
      out.model = piperModel
    }
    return { ...out, available: true }
  }

  const engineById = (id) => {
    const engine = ENGINES.find(e => e.id === id)
    if (!engine) throw bad(`engine must be one of ${ENGINES.map(e => e.id).join(', ')}`)
    return engine
  }

  const ready = async (id) => {
    const found = await status(engineById(id))
    if (!found.available) throw unavailable(found.reason)
    return found
  }

  // [{ id, label, available, reason }] for every engine; runs nothing
  const detect = async () => Promise.all(ENGINES.map(async (engine) => {
    const { available, reason } = await status(engine)
    return { id: engine.id, label: engine.label, available, reason }
  }))

  // [{ id, name, language }] from the engine itself (cached for 10 minutes)
  const voices = async (id) => {
    const { engine, binary, model } = await ready(id)
    if (engine.id === 'piper') {
      const name = path.basename(model, '.onnx')
      return [{ id: name, name, language: null }]
    }
    const cached = voiceCache.get(id)
    if (cached && cached.binary === binary && Date.now() - cached.at < VOICE_TTL_MS) return cached.list
    const result = await run(binary, engine.listArgs, { timeout: LIMITS.listTimeoutMs })
    if (!result.ok) throw failed(`${engine.label} could not list its voices: ${firstLine(result.stderr) || `exit ${result.code}`}`)
    const list = engine.parseVoices(result.stdout)
    voiceCache.set(id, { binary, list, at: Date.now() })
    return list
  }

  // -> WAV Buffer of the spoken text
  const synthesize = async ({ engine: id, voice, text }) => {
    const found = await ready(id)
    const clean = cleanText(text)
    if (typeof voice !== 'string' || !(await voices(id)).some(v => v.id === voice)) throw bad(`Unknown voice for ${found.engine.label}; pick one from its voice list`)

    const dir = await fsp.mkdtemp(path.join(tmpRoot, 'void-vocals-'))
    try {
      const textFile = path.join(dir, 'text.txt')
      const outFile = path.join(dir, 'speech.wav')
      await fsp.writeFile(textFile, clean, { mode: 0o600 })
      const args = found.engine.args({ voice, textFile, outFile, model: found.model })
      const result = await run(found.binary, args, { timeout: LIMITS.synthTimeoutMs, ...(found.engine.stdin ? { input: clean } : {}) })
      if (result.code === 'ETIMEDOUT') throw failed(`${found.engine.label} timed out after ${LIMITS.synthTimeoutMs / 1000} s`)
      if (!result.ok) throw failed(`${found.engine.label} failed (exit ${result.code}): ${firstLine(result.stderr) || 'no message'}`)
      const size = (await fsp.stat(outFile).catch(() => null))?.size
      if (!size) throw failed(`${found.engine.label} produced no audio`)
      if (size > LIMITS.outputBytes) throw failed(`${found.engine.label} produced more than 50 MiB of audio`)
      return await fsp.readFile(outFile)
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  }

  return { detect, voices, synthesize }
}

module.exports = { LIMITS, createRunner, which, parseSayVoices, parseEspeakVoices, cleanText, createEngines }
