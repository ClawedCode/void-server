// The SuperCollider audio engine (GPL-3.0, an external program the owner installs). The code builds a
// Score (docs/MEDIA.md, SuperCollider); sclang turns it into an OSC score and scsynth renders it in
// non-real-time mode to raw float samples. By default both run in a throwaway Docker container built from
// docker/supercollider (./docker.js); native mode runs an installed sclang/scsynth with the server's
// permissions, and only for code the owner wrote or saved. render() returns Float32 channel data for the
// shared result pipeline (checks, 16-bit WAV, analysis) in services/audio-render-service.js.
const crypto = require('crypto')
const fs = require('fs')
const fsp = fs.promises
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { HttpError } = require('../../http-error')
const { RenderCodeError } = require('../../media-render/runner')
const { validateRenderOptions } = require('../validate')
const { checkCode, assertRenderableCode } = require('./check')
const { IMAGE, CONTEXT_DIR, LIMITS, buildArgs, dockerRunArgs, inspectImage, instanceLabel, removeOrphans } = require('./docker')
const { runStep } = require('./process')
const { parseEvents, parseSyntaxError, parseServerErrors, deinterleave } = require('./output')
const { createSettingsStore } = require('./settings')
const { DATA_DIR } = require('../../../utils/data-dir')
const { runStreaming, installerEnv } = require('../../../services/ai/jobs')

const ID = 'supercollider'
const NAME = 'SuperCollider'
const LICENSE = 'GPL-3.0'
const SOURCE = 'https://github.com/supercollider/supercollider'
const SEED = 1 // as the Tone.js renderer: the same code gives the same audio from the same image build
// build-score.scd starts the piece one block (64 frames) in, after a synth that seeds scsynth's random
// generator; those frames are dropped
const PREROLL_FRAMES = 64
const RENDER_TIMEOUT_MS = 10 * 60 * 1000
const PROBE_TIMEOUT_MS = 10000
// scsynth renders whole blocks past the end; anything beyond this much extra is not a render of the score
const AUDIO_SLACK_BYTES = 1024 * 1024
// render.sh opens the container's audio stream with a random 32-character marker it also prints on stderr
const MARKER_BYTES = 32
const BUILD_SCORE = path.join(CONTEXT_DIR, 'build-score.scd')
const MAC_APP = '/Applications/SuperCollider.app/Contents'
const NATIVE_CANDIDATES = {
  sclang: [`${MAC_APP}/MacOS/sclang`],
  scsynth: [`${MAC_APP}/Resources/scsynth`]
}
const SOFTWARE = 'Settings › AI › Software'

const execFileP = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
    if (err) return reject(Object.assign(err, { stderr: String(stderr) }))
    resolve({ stdout: String(stdout), stderr: String(stderr) })
  })
})

// A program on PATH, or null
const whichOnPath = (command) => {
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, command)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

// The installer environment, plus the variables that choose which Docker engine the CLI talks to (the same
// one the image checks reach)
const dockerEnv = (source = process.env) => {
  const env = installerEnv(source)
  for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY']) {
    if (source[key] !== undefined) env[key] = source[key]
  }
  return env
}

// What native sclang and scsynth get from the server's environment: a PATH, HOME (sclang keeps its user
// files there) and a locale, never the rest (tokens and keys stay with the server)
const nativeEnv = (source = process.env) => ({
  PATH: source.PATH || '/usr/bin:/bin',
  HOME: source.HOME || os.homedir(),
  LANG: source.LANG || 'C.UTF-8',
  QT_QPA_PLATFORM: 'offscreen'
})

const isDockerHost = () => require('../../../services/version-service').isDocker()

/**
 * Where a track's code came from, for native mode: 'owner' (written by the owner, or changed and saved by
 * them), 'ai' (written by a model) or 'peer' (received from another server), as long as it is the code
 * that arrived. The caller derives it from the stored track metadata and the code (audio-library-service
 * codeOrigin), never from anything in a request; a missing origin is refused like a peer's.
 */
const NATIVE_REFUSALS = {
  peer: 'This code came from a peer',
  ai: 'This code was written by an AI'
}
const nativeRefusal = (origin) => {
  if (origin === 'owner') return null
  const why = NATIVE_REFUSALS[origin] || 'Where this code came from is not known'
  return `${why}. Native SuperCollider runs code with the server's own permissions, so it only runs code you wrote or changed yourself: read the code, make it your own in the editor and save it, or switch SuperCollider back to the Docker sandbox.`
}

const createSuperColliderEngine = ({
  settings = createSettingsStore(),
  exec = execFileP,
  spawn,
  which = whichOnPath,
  exists = fs.existsSync,
  isDocker = isDockerHost,
  platform = process.platform,
  tmpRoot = os.tmpdir(),
  limits = LIMITS,
  timeoutMs = RENDER_TIMEOUT_MS,
  instance = instanceLabel(DATA_DIR),
  run = runStreaming
} = {}) => {
  const findNative = (configured, command) =>
    configured || which(command) || (platform === 'darwin' ? NATIVE_CANDIDATES[command].find(exists) : null) || null

  const nativePrograms = (current) => ({ sclang: findNative(current.sclang, 'sclang'), scsynth: findNative(current.scsynth, 'scsynth') })

  // -> { installed, available, reason, state, version, details }; details.docker: missing, down, up or host
  const dockerStatus = async () => {
    if (isDocker()) {
      return { installed: false, available: false, state: 'not-installed', version: null, reason: 'Not available while Void Server itself runs in Docker: run the server natively to render SuperCollider in its sandbox, or use native mode', details: { docker: 'host', image: null } }
    }
    const image = await inspectImage(exec)
    const details = { docker: image.docker, image: { name: IMAGE, present: image.present, current: image.current, version: image.version } }
    const base = { version: image.version, details }
    if (image.docker === 'missing') return { ...base, installed: false, available: false, state: 'not-installed', reason: `Needs Docker: install Docker, then build the SuperCollider image in ${SOFTWARE}` }
    if (image.docker === 'down') return { ...base, installed: false, available: false, state: 'not-installed', reason: 'Docker is not running: start Docker and try again' }
    if (!image.present) return { ...base, installed: false, available: false, state: 'not-installed', reason: `Build the SuperCollider image in ${SOFTWARE} (GPL-3.0, built on this machine)` }
    if (!image.current) return { ...base, installed: true, available: false, state: 'outdated', reason: `The SuperCollider image was built from older files: build it again in ${SOFTWARE}` }
    return { ...base, installed: true, available: true, state: 'installed', reason: null }
  }

  const nativeStatus = (current) => {
    if (platform === 'win32') return { installed: false, available: false, state: 'not-installed', version: null, reason: 'Native SuperCollider rendering is not supported on Windows: use the Docker sandbox', details: { native: null } }
    const found = nativePrograms(current)
    const details = { native: { sclang: !!found.sclang, scsynth: !!found.scsynth } }
    const missing = Object.keys(found).filter(name => !found[name])
    if (missing.length) {
      return { installed: false, available: false, state: 'not-installed', version: null, reason: `${missing.join(' and ')} not found: install SuperCollider or set the program paths in ${SOFTWARE}`, details }
    }
    return { installed: true, available: true, state: 'installed', version: null, reason: null, details }
  }

  /**
   * -> { installed, available, reason, state, version, details: { mode, sandboxed, nativeSince, docker?,
   * image?, native? } }. No host paths: the configured program paths are in getSettings() only.
   */
  const status = async () => {
    const current = await settings.read()
    const native = current.mode === 'native'
    const state = native ? nativeStatus(current) : await dockerStatus()
    return { ...state, details: { mode: current.mode, sandboxed: !native, nativeSince: current.nativeSince, ...state.details } }
  }

  // Static checks and render options -> { ok, errors, warnings, options }; bad options are a 400
  const check = async (code, options = {}) => ({ ...checkCode(code), options: validateRenderOptions(options, '') })

  // The outcome of the step that ran the code -> a RenderCodeError for problems with the code, or null
  const codeProblem = (log) => {
    const events = parseEvents(log)
    if (events.syntax) {
      const { message, line, column } = parseSyntaxError(log)
      const where = line ? ` (line ${line}${column ? `, column ${column}` : ''})` : ''
      return { events, error: new RenderCodeError(`Syntax error: ${message}${where}`, { line, column }) }
    }
    if (events.error) return { events, error: new RenderCodeError(events.error) }
    return { events, error: null }
  }

  // A step that did not finish normally -> the error to report, or null
  const stepFailure = (result, { label, timeLimitMs }) => {
    if (result.aborted) return new Error('The render was cancelled')
    if (result.timedOut) return new RenderCodeError(`${label} took longer than ${Math.round(timeLimitMs / 1000)} s; the code may never finish`)
    if (result.overflow) return new RenderCodeError(`${label} produced more audio than the requested length: the render was stopped`)
    if (result.error) return new Error(`${label} could not start: ${result.error.message}`)
    return null
  }

  // redact(text): native logs name host paths; the message names the job directory and home as <job> and ~
  const exitFailure = (result, label, redact = (text) => text) => {
    if (result.code === 137 || result.signal === 'SIGKILL') {
      return new RenderCodeError(`${label} was stopped: it ran out of memory (limit ${limits.memory}) or time`)
    }
    const tail = redact(result.log.trim().split('\n').slice(-3).join(' ')).slice(-300)
    return new Error(`${label} exited with code ${result.code}${tail ? `: ${tail}` : ''}`)
  }

  const renderDocker = async ({ inputDir, durationSec, sampleRate, channels, signal, maxAudioBytes, onAudioBytes }) => {
    const name = `void-sc-render-${crypto.randomBytes(6).toString('hex')}`
    const result = await runStep({
      command: 'docker',
      args: dockerRunArgs({ name, instance, inputDir, durationSec, sampleRate, channels, seed: SEED, timeLimitSec: timeoutMs / 1000, limits }),
      audioFd: 1,
      maxAudioBytes: maxAudioBytes + MARKER_BYTES,
      timeoutMs,
      signal,
      onAudioBytes,
      // Stops and removes the container, also one created after the CLI was killed
      kill: async () => {
        await exec('docker', ['rm', '-f', name]).catch(() => {})
        setTimeout(() => exec('docker', ['rm', '-f', name]).catch(() => {}), 5000).unref()
      },
      spawn
    })
    const failure = stepFailure(result, { label: 'The SuperCollider render', timeLimitMs: timeoutMs })
    if (failure) throw failure
    const { events, error } = codeProblem(result.log)
    if (error) throw error
    if (result.code !== 0) throw exitFailure(result, 'The SuperCollider container')
    // Bytes before the marker were written to the pipe by something the code started, not by scsynth
    const marker = events.marker ? Buffer.from(events.marker, 'ascii') : null
    if (!marker || !result.audio.subarray(0, MARKER_BYTES).equals(marker)) {
      throw new RenderCodeError('Something other than scsynth wrote to the audio output, so the render was refused')
    }
    return { audio: result.audio.subarray(MARKER_BYTES), log: result.log, events }
  }

  const renderNative = async ({ programs, jobDir, durationSec, sampleRate, channels, signal, maxAudioBytes, onAudioBytes }) => {
    const env = nativeEnv()
    const home = os.homedir()
    // The job directory as given and as the programs see it (on macOS /var is /private/var)
    const jobPaths = [fs.realpathSync(jobDir), jobDir]
    const redact = (text) => {
      const named = jobPaths.reduce((out, dir) => out.split(dir).join('<job>'), text)
      return home && home !== '/' ? named.split(home).join('~') : named
    }
    const started = Date.now()
    const scorePath = path.join(jobDir, 'score.osc')
    const built = await runStep({
      command: programs.sclang,
      args: [BUILD_SCORE, path.join(jobDir, 'piece.scd'), scorePath, String(durationSec), String(SEED), String(sampleRate), String(channels)],
      env,
      cwd: jobDir,
      timeoutMs,
      signal,
      group: true,
      spawn
    })
    const buildFailure = stepFailure(built, { label: 'sclang', timeLimitMs: timeoutMs })
    if (buildFailure) throw buildFailure
    const { events, error } = codeProblem(built.log)
    if (error) throw error
    if (built.code !== 0 || !events.scored) throw exitFailure(built, 'sclang', redact)

    const remaining = Math.max(1000, timeoutMs - (Date.now() - started))
    const synth = await runStep({
      command: programs.scsynth,
      args: ['-i', '0', '-o', String(channels), '-m', '65536', '-D', '0', '-R', '0', '-N', scorePath, '_', '/dev/fd/3', String(sampleRate), 'raw', 'float'],
      env,
      cwd: jobDir,
      audioFd: 3,
      maxAudioBytes,
      timeoutMs: remaining,
      signal,
      onAudioBytes,
      group: true,
      spawn
    })
    const synthFailure = stepFailure(synth, { label: 'scsynth', timeLimitMs: remaining })
    if (synthFailure) throw synthFailure
    if (synth.code !== 0) throw exitFailure(synth, 'scsynth', redact)
    return { audio: synth.audio, log: `${built.log}\n${synth.log}`, events }
  }

  /**
   * { code, durationSec, sampleRate, channels, signal, onProgress, origin } -> { sampleRate, channelData,
   * pageErrors, warnings, mode }. The options are validated again here (they size the output cap and the
   * buffers); origin as for nativeRefusal.
   */
  const render = async ({ code, signal, onProgress = () => {}, origin, ...input } = {}) => {
    const { warnings: codeWarnings } = assertRenderableCode(code)
    const { durationSec, sampleRate, channels } = validateRenderOptions(input, '')
    const current = await settings.read()
    const native = current.mode === 'native'
    if (native) {
      const refusal = nativeRefusal(origin)
      if (refusal) throw new HttpError(403, refusal)
    }
    const state = native ? nativeStatus(current) : await dockerStatus()
    if (!state.available) throw new HttpError(503, `SuperCollider is not available: ${state.reason}`)

    const frames = Math.round(durationSec * sampleRate)
    const expectedBytes = (frames + PREROLL_FRAMES) * channels * 4
    const jobDir = await fsp.mkdtemp(path.join(tmpRoot, 'void-sc-'))
    try {
      // The container runs as an unprivileged user that must be able to read the mounted input
      const inputDir = path.join(jobDir, 'in')
      await fsp.mkdir(inputDir, { mode: 0o755 })
      await fsp.chmod(jobDir, 0o755)
      await fsp.writeFile(path.join(inputDir, 'piece.scd'), code, { mode: 0o644 })
      const step = {
        durationSec,
        sampleRate,
        channels,
        signal,
        maxAudioBytes: expectedBytes + AUDIO_SLACK_BYTES,
        onAudioBytes: (bytes) => onProgress(Math.min(1, bytes / expectedBytes))
      }
      const { audio, log, events } = native
        ? await renderNative({ ...step, programs: nativePrograms(current), jobDir: inputDir })
        : await renderDocker({ ...step, inputDir })
      const { channelData, framesReceived } = deinterleave(audio.subarray(PREROLL_FRAMES * channels * 4), channels, frames)
      const warnings = [...codeWarnings, ...events.warnings]
      if (framesReceived < frames) {
        warnings.push({ code: 'short-render', message: `scsynth stopped ${((frames - framesReceived) / sampleRate).toFixed(2)} s before the end; the rest is silence` })
      }
      onProgress(1)
      return { sampleRate, channelData, pageErrors: parseServerErrors(log), warnings, mode: current.mode }
    } finally {
      await fsp.rm(jobDir, { recursive: true, force: true })
    }
  }

  // Removes render containers this server left behind (a crash mid-render); call once at startup
  const cleanup = () => removeOrphans(exec, instance)

  // Builds the sandbox image on this machine (docker build of docker/supercollider), streaming its output;
  // an image that is there already is rebuilt without the cache -> status()
  const install = async ({ emit = () => {}, signal } = {}) => {
    if (isDocker()) throw new HttpError(409, 'Void Server runs in Docker here: the SuperCollider image is built on a host that runs the server natively')
    const before = await inspectImage(exec)
    const args = buildArgs({ update: before.present })
    // The log shows the build context as the repository path, not this machine's
    emit(`$ docker ${args.map(arg => (arg === CONTEXT_DIR ? 'docker/supercollider' : arg)).join(' ')}`)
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

  // Why native mode will not run code of this origin (a message), or null; always null in the sandbox
  const refusal = async (origin) => ((await settings.read()).mode === 'native' ? nativeRefusal(origin) : null)

  return {
    id: ID,
    name: NAME,
    license: LICENSE,
    source: SOURCE,
    liveSupported: false,
    status,
    check,
    render,
    refusal,
    install,
    uninstall,
    getSettings: () => settings.read(),
    updateSettings: (input) => settings.update(input),
    cleanup
  }
}

module.exports = { createSuperColliderEngine, nativeRefusal, nativeEnv, ID, NAME, LICENSE, SEED, PREROLL_FRAMES, MARKER_BYTES }
