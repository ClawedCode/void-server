// Runs one SuperCollider step (a `docker run`, or native sclang/scsynth) without a shell, collecting the
// audio it streams on one file descriptor (capped) and the text it prints (the last LOG_MAX characters).
// Never rejects: resolves { code, signal, audio, log, timedOut, aborted, overflow, error }.
const { spawn: nodeSpawn } = require('child_process')

const LOG_MAX = 64 * 1024

/**
 * command, args: what to run. audioFd: the descriptor the audio arrives on (1 = stdout, 3 = an extra
 * pipe), or null when the step makes no audio. maxAudioBytes: more than this kills the process
 * (overflow). onAudioBytes(total): progress. kill(): stops the process tree (a `docker kill` for a
 * container), called on timeout, abort or overflow, after the process itself is sent SIGKILL. group: run
 * the process in its own process group and SIGKILL the whole group when it stops or ends, so nothing it
 * started outlives it (native sclang and scsynth).
 */
const runStep = ({
  command, args, env, cwd, audioFd = null, maxAudioBytes = 0, timeoutMs, signal,
  onAudioBytes = () => {}, kill = async () => {}, group = false, spawn = nodeSpawn
}) => new Promise((resolve) => {
  const stdio = ['ignore', 'pipe', 'pipe']
  if (audioFd === 3) stdio.push('pipe')
  let child
  try {
    child = spawn(command, args, { env, cwd, stdio, detached: group, windowsHide: true })
  } catch (error) {
    resolve({ code: -1, signal: null, audio: null, log: '', timedOut: false, aborted: false, overflow: false, error })
    return
  }

  const chunks = []
  let audioBytes = 0
  let log = ''
  let stopped = null // 'timeout' | 'abort' | 'overflow'
  let spawnError = null

  const killGroup = () => {
    // The group can be gone already (ESRCH); a stop must never throw
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
  }
  const stop = (reason) => {
    if (stopped) return
    stopped = reason
    child.kill('SIGKILL')
    if (group && child.pid) killGroup()
    Promise.resolve().then(kill).catch(() => {})
  }
  const appendLog = (chunk) => {
    log += chunk.toString('utf8')
    if (log.length > LOG_MAX) log = log.slice(log.length - LOG_MAX)
  }

  const audioStream = audioFd === null ? null : child.stdio[audioFd]
  for (const fd of [1, 2]) if (fd !== audioFd) child.stdio[fd].on('data', appendLog)
  if (audioStream) {
    audioStream.on('data', (chunk) => {
      if (stopped) return
      audioBytes += chunk.length
      if (audioBytes > maxAudioBytes) return stop('overflow')
      chunks.push(chunk)
      onAudioBytes(audioBytes)
    })
  }

  const timer = setTimeout(() => stop('timeout'), timeoutMs)
  const onAbort = () => stop('abort')
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })

  child.on('error', (err) => { spawnError = err })
  // On exit, not close: a leftover child holding the pipes open would hold back 'close'
  child.on('exit', () => { if (group && child.pid) killGroup() })
  child.on('close', (code, exitSignal) => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    resolve({
      code: spawnError ? -1 : code,
      signal: exitSignal,
      audio: audioStream ? Buffer.concat(chunks) : null,
      log,
      timedOut: stopped === 'timeout',
      aborted: stopped === 'abort',
      overflow: stopped === 'overflow',
      error: spawnError
    })
  })
})

module.exports = { runStep, LOG_MAX }
