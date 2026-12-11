/**
 * Plugin worker supervisor
 *
 * Runs one plugin's long-running worker (the `worker` capability): { start(ctx), stop() }.
 * start({ signal, log, fail }) may be async; it rejecting, or the worker calling fail(err) later, is a
 * crash. A crash stops the worker (best effort), records a short error code (never the message, which
 * could carry anything), and schedules a restart with exponential backoff. After maxRestarts crashes in a
 * row it gives up and stays crashed until start() is called again; a run that lasted resetAfterMs gets a
 * fresh budget. stop() cancels a pending restart, aborts the signal and waits for the worker's stop,
 * bounded by stopTimeoutMs.
 *
 * States: stopped, starting, running, stopping, crashed.
 */
const DEFAULT_BACKOFF = { baseMs: 1000, maxMs: 60_000, maxRestarts: 5, resetAfterMs: 10 * 60_000 }
const DEFAULT_STOP_TIMEOUT_MS = 5000
const CODE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/

const realClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id)
}

// A short machine code for an error: its string `code`, else a non-generic error class name, else 'error'.
const errorCodeOf = (err) => {
  if (err && typeof err.code === 'string' && CODE.test(err.code)) return err.code
  if (err instanceof Error && err.name !== 'Error' && CODE.test(err.name)) return err.name
  return 'error'
}

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString())

function createWorkerSupervisor ({
  pluginName,
  worker,
  clock = realClock,
  backoff = {},
  stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
  log = (line) => console.log(line),
  onCrash = () => {},
  onStatus = () => {}
}) {
  const limits = { ...DEFAULT_BACKOFF, ...backoff }
  let state = 'stopped'
  let generation = 0
  let controller = null
  let restartTimer = null
  let restarts = 0
  let startedAt = null
  let lastErrorCode = null
  let lastErrorAt = null
  let nextRestartAt = null
  let gaveUp = false

  const status = () => ({
    state,
    lastErrorCode,
    lastErrorAt: iso(lastErrorAt),
    restarts,
    startedAt: iso(startedAt),
    nextRestartAt: iso(nextRestartAt),
    gaveUp
  })

  const setState = (next) => {
    state = next
    onStatus(status())
  }

  const clearRestart = () => {
    if (restartTimer !== null) clock.clearTimer(restartTimer)
    restartTimer = null
    nextRestartAt = null
  }

  // The worker's stop, never rejecting and never waiting past stopTimeoutMs.
  const callStop = () => new Promise((resolve) => {
    const timer = setTimeout(() => {
      log(`⚠️ ${pluginName} worker stop timed out after ${stopTimeoutMs}ms`)
      resolve()
    }, stopTimeoutMs)
    timer.unref?.()
    Promise.resolve()
      .then(() => worker.stop?.())
      .catch(err => log(`⚠️ ${pluginName} worker stop failed (${errorCodeOf(err)})`))
      .finally(() => { clearTimeout(timer); resolve() })
  })

  const crash = async (run, err) => {
    if (run !== generation || state === 'stopping' || state === 'stopped' || state === 'crashed') return
    generation += 1
    controller?.abort()
    lastErrorCode = errorCodeOf(err)
    lastErrorAt = clock.now()
    if (startedAt !== null && lastErrorAt - startedAt >= limits.resetAfterMs) restarts = 0
    gaveUp = restarts >= limits.maxRestarts
    const restartInMs = gaveUp ? null : Math.min(limits.baseMs * 2 ** restarts, limits.maxMs)
    nextRestartAt = gaveUp ? null : lastErrorAt + restartInMs
    setState('crashed')
    log(`❌ ${pluginName} worker crashed (${lastErrorCode})${gaveUp ? `; gave up after ${restarts} restarts` : `; restarting in ${restartInMs}ms`}`)
    await callStop()
    if (!gaveUp && state === 'crashed') {
      restartTimer = clock.setTimer(() => {
        restartTimer = null
        nextRestartAt = null
        restarts += 1
        run1()
      }, restartInMs)
    }
    Promise.resolve()
      .then(() => onCrash({ code: lastErrorCode, restarts, gaveUp, restartInMs }))
      .catch(e => log(`⚠️ ${pluginName} worker crash report failed (${errorCodeOf(e)})`))
  }

  // One run of the worker; resolves once it started (or crashed while starting).
  const run1 = async () => {
    generation += 1
    const run = generation
    controller = new AbortController()
    startedAt = clock.now()
    setState('starting')
    const fail = (err) => { crash(run, err) }
    const ctx = { signal: controller.signal, log: (line) => log(`[${pluginName} worker] ${line}`), fail }
    const error = await Promise.resolve()
      .then(() => worker.start(ctx))
      .then(() => null, err => err || new Error('worker start failed'))
    if (run !== generation) return
    if (error) return crash(run, error)
    setState('running')
  }

  const start = async () => {
    if (state === 'running' || state === 'starting') return
    clearRestart()
    if (state === 'crashed') {
      restarts = 0
      gaveUp = false
    }
    await run1()
  }

  const stop = async () => {
    clearRestart()
    if (state === 'stopped') return
    const wasCrashed = state === 'crashed'
    generation += 1
    controller?.abort()
    setState('stopping')
    if (!wasCrashed) await callStop()
    setState('stopped')
  }

  return { start, stop, status }
}

module.exports = { createWorkerSupervisor, errorCodeOf, DEFAULT_BACKOFF }
