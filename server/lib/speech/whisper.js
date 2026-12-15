// Local speech to text for chat dictation: whisper.cpp (MIT, an external program the owner installs) turns a
// recording into text on this machine. By default whisper-cli runs in a throwaway Docker container built
// from docker/whisper (./docker.js); native mode runs the owner's own whisper-cli. The model is a pinned file
// in data/speech/models (./models.js). Recordings are checked and rewritten (./wav.js), kept in a temp
// directory only while whisper-cli reads them, and never stored. ADR 0032, docs/CHAT.md "Voice".
const crypto = require('crypto')
const fs = require('fs')
const fsp = fs.promises
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { HttpError } = require('../http-error')
const { runStep } = require('../audio-render/supercollider/process')
const { IMAGE, CONTEXT_DIR, LIMITS, buildArgs, dockerRunArgs, inspectImage, instanceLabel, removeOrphans } = require('./docker')
const { parseDictationWav, encodeWav, SILENCE_PEAK, MAX_SECONDS, SAMPLE_RATE } = require('./wav')
const { createSettingsStore, probeVersion, parseVersion, PROGRAM } = require('./settings')
const { createModelStore, modelById, MODELS, REPOSITORY, REVISION } = require('./models')
const { DATA_DIR } = require('../../utils/data-dir')
const { runStreaming, installerEnv } = require('../../services/ai/jobs')

const ID = 'whisper'
const NAME = 'whisper.cpp'
const LICENSE = 'MIT'
const SOURCE = 'https://github.com/ggml-org/whisper.cpp'
const SOFTWARE = 'Settings › AI › Software'
const PROBE_TIMEOUT_MS = 10000
// whisper-cli prints only the text; more than this is not a transcript of a few minutes of speech
const MAX_TEXT_BYTES = 256 * 1024
// One transcription runs at a time; one more may wait
const MAX_WAITING = 1
const NATIVE_CANDIDATES = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']

// Time for a recording: model loading plus a generous multiple of its length (the small model on a slow CPU)
const timeLimitMs = (durationSec) => 60000 + Math.ceil(durationSec) * 3000

const defaultThreads = () => Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : os.cpus().length))

const execFileP = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
    if (err) return reject(Object.assign(err, { stderr: String(stderr) }))
    resolve({ stdout: String(stdout), stderr: String(stderr) })
  })
})

const whichOnPath = (command) => {
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, command)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

// The installer environment plus the variables that choose which Docker engine the CLI talks to
const dockerEnv = (source = process.env) => {
  const env = installerEnv(source)
  for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY']) {
    if (source[key] !== undefined) env[key] = source[key]
  }
  return env
}

// What a native whisper-cli gets from the server's environment: a PATH, HOME and a locale, never the rest
const nativeEnv = (source = process.env) => ({ PATH: source.PATH || '/usr/bin:/bin', HOME: source.HOME || os.homedir(), LANG: source.LANG || 'C.UTF-8' })

// whisper-cli's arguments for one recording (paths as whisper-cli sees them): no timestamps, nothing but the text
const whisperArgs = ({ modelPath, audioPath, language, threads }) =>
  ['-m', modelPath, '-f', audioPath, '-l', language, '-t', String(threads), '-nt', '-np']

// whisper-cli's output -> the dictated text: one line, without its markers for non-speech ([BLANK_AUDIO], [MUSIC])
const cleanTranscript = (output) => String(output || '')
  .replace(/\[[A-Z][A-Z _]*\]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const isDockerHost = () => require('../../services/version-service').isDocker()

const createSpeechEngine = ({
  settings = createSettingsStore(),
  models = createModelStore(),
  exec = execFileP,
  spawn,
  which = whichOnPath,
  exists = fs.existsSync,
  probe = probeVersion,
  isDocker = isDockerHost,
  platform = process.platform,
  tmpRoot = os.tmpdir(),
  limits = LIMITS,
  threads = defaultThreads(),
  instance = instanceLabel(DATA_DIR),
  run = runStreaming,
  timeLimit = timeLimitMs
} = {}) => {
  const findNative = (current) =>
    current.whisper || which(PROGRAM) || (platform === 'darwin' ? NATIVE_CANDIDATES.find(exists) : null) || null

  // A native program's version, asked once per path
  const versions = new Map()
  const nativeVersion = async (file) => {
    if (!versions.has(file)) versions.set(file, parseVersion(await probe(file)))
    return versions.get(file)
  }

  // -> { installed, state, version, reason, details } for the program, in the chosen mode
  const dockerProgram = async () => {
    if (isDocker()) {
      return { installed: false, state: 'not-installed', version: null, reason: 'Not available while Void Server itself runs in Docker: run the server natively to transcribe in the sandbox, or use native mode', details: { docker: 'host', image: null } }
    }
    const image = await inspectImage(exec)
    const details = { docker: image.docker, image: { name: IMAGE, present: image.present, current: image.current, version: image.version } }
    const base = { version: image.version, details }
    if (image.docker === 'missing') return { ...base, installed: false, state: 'not-installed', reason: `Needs Docker: install Docker, then build the whisper.cpp image in ${SOFTWARE}` }
    if (image.docker === 'down') return { ...base, installed: false, state: 'not-installed', reason: 'Docker is not running: start Docker and try again' }
    if (!image.present) return { ...base, installed: false, state: 'not-installed', reason: `Build the whisper.cpp image in ${SOFTWARE} (MIT, built on this machine)` }
    if (!image.current) return { ...base, installed: true, state: 'outdated', reason: `The whisper.cpp image was built from older files: build it again in ${SOFTWARE}` }
    return { ...base, installed: true, state: 'installed', reason: null }
  }

  const nativeProgram = async (current) => {
    if (platform === 'win32') return { installed: false, state: 'not-installed', version: null, reason: 'Native whisper.cpp is not supported on Windows: use the Docker sandbox', details: { native: null } }
    const file = findNative(current)
    if (!file) return { installed: false, state: 'not-installed', version: null, reason: `${PROGRAM} not found: install whisper.cpp or set its path in ${SOFTWARE}`, details: { native: { found: false } } }
    const version = await nativeVersion(file)
    if (!version) return { installed: false, state: 'damaged', version: null, reason: `The ${PROGRAM} found does not answer --version as whisper.cpp's does`, details: { native: { found: true } } }
    return { installed: true, state: 'installed', version, reason: null, details: { native: { found: true } } }
  }

  /**
   * -> { id, name, license, source, installed, available, state, version, reason, details: { mode, sandboxed,
   * nativeSince, model, language, docker?, image?, native? }, models, limits }. available: dictation can
   * run now (the program and the chosen model are there). No host paths: those are in getSettings() only.
   */
  const status = async () => {
    const current = await settings.read()
    const native = current.mode === 'native'
    const program = native ? await nativeProgram(current) : await dockerProgram()
    const list = await models.list()
    const model = list.find(m => m.id === current.model) || list.find(m => m.id === MODELS[0].id)
    const modelReason = model.installed ? null : `Download the ${model.name} model in ${SOFTWARE}`
    const ready = program.state === 'installed' && model.installed
    return {
      id: ID,
      name: NAME,
      license: LICENSE,
      source: SOURCE,
      installed: program.installed,
      available: ready,
      state: program.state,
      version: program.version,
      reason: program.state === 'installed' ? modelReason : program.reason,
      details: {
        mode: current.mode,
        sandboxed: !native,
        nativeSince: current.nativeSince,
        model: model.id,
        language: model.english ? 'en' : current.language,
        ...program.details
      },
      models: list,
      modelSource: { repository: REPOSITORY, revision: REVISION },
      limits: { maxSeconds: MAX_SECONDS, sampleRate: SAMPLE_RATE }
    }
  }

  const failure = (result, label, limitMs, redact = (text) => text) => {
    if (result.aborted) return new HttpError(499, 'The transcription was cancelled')
    if (result.timedOut) return new HttpError(504, `${label} took longer than ${Math.round(limitMs / 1000)} s`)
    if (result.overflow) return new HttpError(502, `${label} printed more text than a recording can hold: stopped`)
    if (result.error) return new HttpError(500, `${label} could not start: ${result.error.message}`)
    if (result.code === 137 || result.signal === 'SIGKILL') return new HttpError(502, `${label} was stopped: it ran out of memory (limit ${limits.memory}) or time`)
    if (result.code !== 0) {
      const tail = redact(result.log.trim().split('\n').slice(-3).join(' ')).slice(-300)
      return new HttpError(502, `${label} exited with code ${result.code}${tail ? `: ${tail}` : ''}`)
    }
    return null
  }

  const runDocker = async ({ inputDir, modelFile, language, timeoutMs, signal }) => {
    const name = `void-stt-${crypto.randomBytes(6).toString('hex')}`
    const args = dockerRunArgs({
      name, instance, inputDir, modelFile, threads, limits,
      whisperArgs: whisperArgs({ modelPath: '/models/model.bin', audioPath: '/work/in/audio.wav', language, threads })
    })
    const result = await runStep({
      command: 'docker', args, audioFd: 1, maxAudioBytes: MAX_TEXT_BYTES, timeoutMs, signal, spawn,
      kill: async () => {
        await exec('docker', ['rm', '-f', name]).catch(() => {})
        setTimeout(() => exec('docker', ['rm', '-f', name]).catch(() => {}), 5000).unref()
      }
    })
    const problem = failure(result, 'The whisper.cpp container', timeoutMs)
    if (problem) throw problem
    return result.audio
  }

  const runNative = async ({ program, jobDir, modelFile, language, timeoutMs, signal }) => {
    const home = os.homedir()
    const jobPaths = [fs.realpathSync(jobDir), jobDir]
    const redact = (text) => {
      const named = jobPaths.reduce((out, dir) => out.split(dir).join('<job>'), text)
      return home && home !== '/' ? named.split(home).join('~') : named
    }
    const result = await runStep({
      command: program,
      args: whisperArgs({ modelPath: modelFile, audioPath: path.join(jobDir, 'audio.wav'), language, threads }),
      env: nativeEnv(),
      cwd: jobDir,
      audioFd: 1,
      maxAudioBytes: MAX_TEXT_BYTES,
      timeoutMs,
      signal,
      group: true,
      spawn
    })
    const problem = failure(result, PROGRAM, timeoutMs, redact)
    if (problem) throw problem
    return result.audio
  }

  // One at a time: the queue is the promise of the last transcription
  let queue = Promise.resolve()
  let pending = 0
  const serial = (task) => {
    if (pending > MAX_WAITING) throw new HttpError(429, 'Another recording is being transcribed: try again in a moment')
    pending++
    const result = queue.then(task)
    queue = result.catch(() => {}).finally(() => { pending-- })
    return result
  }

  /**
   * A WAV recording (Buffer; ./wav.js says which) -> { text, durationSec, model, mode, silent }. 400/413 for
   * the audio, 503 when dictation is not set up, 429 when busy. The recording is gone when this settles.
   */
  const transcribe = async ({ wav, signal } = {}) => {
    const { pcm, durationSec, peak } = parseDictationWav(wav)
    const state = await status()
    if (!state.available) throw new HttpError(503, `Local dictation is not set up: ${state.reason}`)
    const { mode, model: modelId, language } = state.details
    if (peak < SILENCE_PEAK) return { text: '', durationSec, model: modelId, mode, silent: true }
    const current = await settings.read()
    const modelFile = await models.fileOf(modelId)
    if (!modelFile) throw new HttpError(503, 'Local dictation is not set up: the model file is gone')
    const timeoutMs = timeLimit(durationSec)

    const output = await serial(async () => {
      if (signal?.aborted) throw new HttpError(499, 'The transcription was cancelled')
      const jobDir = await fsp.mkdtemp(path.join(tmpRoot, 'void-stt-'))
      try {
        // The job directory stays 0700 (mkdtemp), so no other local user reaches the recording. Native
        // whisper-cli runs as the server's user and needs no more; the container's unprivileged user (65534)
        // sees only the mounted in/ directory and must be able to read it.
        const shared = mode !== 'native'
        const inputDir = path.join(jobDir, 'in')
        await fsp.mkdir(inputDir, { mode: shared ? 0o755 : 0o700 })
        await fsp.chmod(inputDir, shared ? 0o755 : 0o700)
        await fsp.writeFile(path.join(inputDir, 'audio.wav'), encodeWav(pcm), { mode: shared ? 0o644 : 0o600 })
        return mode === 'native'
          ? await runNative({ program: findNative(current), jobDir: inputDir, modelFile, language, timeoutMs, signal })
          : await runDocker({ inputDir, modelFile, language, timeoutMs, signal })
      } finally {
        await fsp.rm(jobDir, { recursive: true, force: true })
      }
    })
    return { text: cleanTranscript(output.toString('utf8')), durationSec, model: modelId, mode, silent: false }
  }

  // Builds the sandbox image on this machine (docker build of docker/whisper), streaming its output -> status()
  const install = async ({ emit = () => {}, signal } = {}) => {
    if (isDocker()) throw new HttpError(409, 'Void Server runs in Docker here: the whisper.cpp image is built on a host that runs the server natively')
    const before = await inspectImage(exec)
    const args = buildArgs({ update: before.present })
    emit(`$ docker ${args.map(arg => (arg === CONTEXT_DIR ? 'docker/whisper' : arg)).join(' ')}`)
    const { code } = await run('docker', args, { emit, signal, env: dockerEnv() })
    if (signal?.aborted) throw new Error('The image build was cancelled')
    if (code !== 0) throw new Error(`docker build exited with code ${code}`)
    return status()
  }

  // Removes the sandbox image -> status()
  const uninstall = async () => {
    await exec('docker', ['image', 'rm', IMAGE]).catch((err) => {
      if (!/no such image/i.test(`${err.stderr || ''} ${err.message}`)) throw new HttpError(500, `docker image rm failed: ${(err.stderr || err.message).trim().slice(0, 200)}`)
    })
    return status()
  }

  const updateSettings = async (input) => {
    const next = await settings.update(input)
    versions.clear()
    return next
  }

  return {
    id: ID,
    name: NAME,
    status,
    transcribe,
    install,
    uninstall,
    installModel: (id, options) => models.install(modelById(id).id, options),
    removeModel: (id) => models.remove(id),
    getSettings: () => settings.read(),
    updateSettings,
    cleanup: () => removeOrphans(exec, instance)
  }
}

module.exports = { createSpeechEngine, whisperArgs, cleanTranscript }
