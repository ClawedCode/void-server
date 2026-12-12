// Agent console sessions: one CLI harness run at a time in the checkout (checkout capability), streamed to
// subscribers, cancellable, with a timeout, and kept as data/void-plugin-devtools/sessions/<id>.json (0600): the
// prompt, preset and harness, start and end, status, exit code, error and the combined output (scrubbed of
// secrets, capped). The newest `keep` sessions are kept. A session the server stopped in the middle of is
// marked interrupted at the next start.
const crypto = require('crypto')
const fs = require('fs')
const { httpError } = require('./errors')

const MAX_PROMPT = 20000
const DEFAULT_TIMEOUT_MINUTES = 10
const MAX_TIMEOUT_MINUTES = 60
const SUMMARY_PROMPT_CHARS = 200

const FINAL_STATUS = { cancelled: 'cancelled', timeout: 'timeout' }

function createAgentSessions ({ dir, checkout, lib, now = () => new Date(), keep = 100, outputCap = 256 * 1024 }) {
  const { readJson, writeJsonAtomic, scrubSecrets, isSafeId, resolveInside } = lib
  const fileOf = (id) => resolveInside(dir, `${id}.json`)
  const save = (session) => writeJsonAtomic(fileOf(session.id), session, { mode: 0o600 })
  let running = null // { session, controller, listeners }
  let settled = Promise.resolve() // the latest run, stored and pruned

  const readAll = async () => {
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.endsWith('.json') && isSafeId(n.slice(0, -5))) : []
    const sessions = await Promise.all(names.map(n => readJson(resolveInside(dir, n), null)))
    return sessions.filter(Boolean).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
  }

  const init = async () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stale = (await readAll()).filter(s => s.status === 'running' && s.id !== running?.session.id)
    await Promise.all(stale.map(s => save({ ...s, status: 'interrupted', endedAt: now().toISOString() })))
  }

  const prune = async () => {
    const old = (await readAll()).slice(keep)
    old.forEach(s => fs.rmSync(fileOf(s.id), { force: true }))
  }

  const emit = (event) => running?.listeners.forEach(listener => listener(event))

  const append = (text) => {
    const { session } = running
    const room = outputCap - session.output.length
    const clean = scrubSecrets(text)
    const kept = clean.slice(0, Math.max(0, room))
    if (kept.length < clean.length) session.outputTruncated = true
    if (!kept) return
    session.output += kept
    emit({ type: 'output', text: kept })
  }

  // The session keeps answering from memory until its final state is stored, so a reader never sees the
  // stored 'running' of a run that has ended; subscribers hear 'end' after that.
  const finish = async (result) => {
    const { session, listeners } = running
    Object.assign(session, {
      status: result.success ? 'done' : (FINAL_STATUS[result.errorCode] || 'failed'),
      endedAt: now().toISOString(),
      exitCode: Number.isInteger(result.exitCode) ? result.exitCode : null,
      error: result.success ? null : scrubSecrets(String(result.error || 'The run failed')).slice(0, 2000),
      // chunks were scrubbed one by one; the whole text catches a secret split across two of them
      output: scrubSecrets(session.output)
    })
    // a failed write must not leave the console blocked or a stream open
    await save(session).finally(() => {
      running = null
      listeners.forEach(listener => listener({ type: 'end', session: summary(session) }))
    })
    await prune()
  }

  const summary = ({ output, ...session }) => ({ ...session, prompt: session.prompt.slice(0, SUMMARY_PROMPT_CHARS) })

  // Starts a run and resolves the new session's summary once it is stored; the run goes on in the background.
  const start = async ({ preset, prompt, timeoutMinutes = DEFAULT_TIMEOUT_MINUTES } = {}) => {
    if (!isSafeId(preset)) throw httpError(400, 'preset must be a preset id')
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT || prompt.includes('\0')) {
      throw httpError(400, `prompt must be text of 1 to ${MAX_PROMPT} characters`)
    }
    if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > MAX_TIMEOUT_MINUTES) {
      throw httpError(400, `timeoutMinutes must be a whole number from 1 to ${MAX_TIMEOUT_MINUTES}`)
    }
    const agent = checkout.agents().find(a => a.id === preset)
    if (!agent) throw httpError(404, `Preset "${preset}" not found`)
    if (!agent.offered) throw httpError(409, agent.reason)
    if (running && running.session.status !== 'running') await settled // ended, its final state still being written
    if (running) throw httpError(409, 'A session is already running; cancel it or wait for it to end')

    const startedAt = now()
    const session = {
      id: `${startedAt.getTime().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      preset,
      presetName: agent.name,
      harness: agent.harness,
      harnessLabel: agent.harnessLabel,
      prompt,
      timeoutMinutes,
      status: 'running',
      startedAt: startedAt.toISOString(),
      endedAt: null,
      exitCode: null,
      error: null,
      output: '',
      outputTruncated: false
    }
    const controller = new AbortController()
    running = { session, controller, listeners: new Set() }
    await save(session)
    settled = checkout.runAgent({
      preset,
      prompt,
      signal: controller.signal,
      timeoutMs: timeoutMinutes * 60 * 1000,
      onOutput: (text) => { if (running?.session === session && session.status === 'running') append(text) }
    }).then(finish, err => finish({ success: false, error: err.message }))
      .catch(err => console.log(`❌ [devtools] could not store session ${session.id}: ${err.message}`))
    return summary(session)
  }

  const cancel = async (id) => {
    if (!running || running.session.id !== id) throw httpError(409, 'That session is not running')
    running.controller.abort()
    return { id }
  }

  const get = async (id) => {
    if (!isSafeId(id)) throw httpError(400, 'Invalid session id')
    if (running?.session.id === id) return { ...running.session }
    const session = await readJson(fileOf(id), null)
    if (!session) throw httpError(404, 'Session not found')
    return session
  }

  const list = async () => (await readAll()).map(summary)

  // listener({ type: 'output', text } | { type: 'end', session }) until the session ends; returns unsubscribe,
  // or null when the session is not running (any more)
  const subscribe = (id, listener) => {
    if (running?.session.id !== id) return null
    const { listeners } = running
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  const current = () => (running?.session.status === 'running' ? summary(running.session) : null)

  // Resolves once the latest run has ended and its session is stored
  const idle = () => settled

  return { init, start, cancel, get, list, subscribe, current, idle }
}

module.exports = { createAgentSessions }
