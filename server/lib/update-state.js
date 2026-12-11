// Shared state of the self-updater (scripts/update.js): the status file, the log path and the run lock.
// Both the server (POST /api/version/update starts a run, GET .../status reads it) and the updater
// process use this module, so they agree on file names, step ids and what counts as stale.
//
//   <dataDir>/update/status.json   written atomically after every step change
//   <dataDir>/update/update.log    output of the current (or last) run; the run before is update.prev.log
//   <dataDir>/update/update.lock   { id, pid, startedAt } of the process running the update
//
// The lock is created exclusively (O_EXCL). It is stale, and taken over, when its pid is dead, when it is
// older than MAX_RUNTIME_MS, or when it is corrupt. When the server starts a run it takes the lock with its
// own pid and `handoff: true`, and the updater adopts it (rewrites it with its own pid), so the lock is
// never free in between. A hand-off nobody adopted within HANDOFF_MS (the updater died at birth) is stale.
// Unlike scheduler run-locks, our own pid is not stale here: it is the server in the middle of a start.
const fs = require('fs')
const path = require('path')
const { readJson, writeJsonAtomic } = require('./atomic-json')
const { isPidAlive: realIsPidAlive } = require('./run-lock')

const fsp = fs.promises
const LOCK_ID = 'update'
const MAX_RUNTIME_MS = 60 * 60 * 1000
const HANDOFF_MS = 2 * 60 * 1000

const STEPS = [
  { id: 'preflight', label: 'Preflight checks' },
  { id: 'fast-forward', label: 'Fast-forward' },
  { id: 'install', label: 'Install dependencies' },
  { id: 'migrate', label: 'Data migrations' },
  { id: 'build', label: 'Build client' },
  { id: 'restart', label: 'Restart' },
  { id: 'health', label: 'Health check' }
]

// running: the updater works; the others are final.
const ACTIVE_STATES = ['starting', 'running']

const updateDir = (dataDir) => path.join(dataDir, 'update')
const statusFile = (dataDir) => path.join(updateDir(dataDir), 'status.json')
const logFile = (dataDir) => path.join(updateDir(dataDir), 'update.log')
const previousLogFile = (dataDir) => path.join(updateDir(dataDir), 'update.prev.log')
const lockFile = (dataDir) => path.join(updateDir(dataDir), `${LOCK_ID}.lock`)

const newRunId = (now = Date.now) => new Date(now()).toISOString().replace(/[:.]/g, '-')

/** A fresh status: every step pending. */
const initialStatus = ({ id, trigger = 'cli', pid = null, now = Date.now }) => ({
  id,
  state: 'starting',
  trigger,
  pid,
  startedAt: new Date(now()).toISOString(),
  updatedAt: new Date(now()).toISOString(),
  finishedAt: null,
  currentStep: null,
  branch: null,
  remote: null,
  from: null,
  to: null,
  steps: STEPS.map(step => ({ ...step, state: 'pending', startedAt: null, finishedAt: null, detail: null })),
  warnings: [],
  result: null
})

const isActive = (status) => !!status && ACTIVE_STATES.includes(status.state)

const ignoreMissing = (err) => { if (err.code !== 'ENOENT') throw err }

function createUpdateState({ dataDir, pid = process.pid, now = Date.now, isPidAlive = realIsPidAlive }) {
  const file = lockFile(dataDir)

  // The lock's contents, or null when it is missing, unreadable or corrupt.
  const lockHolder = () => fsp.readFile(file, 'utf8')
    .then(text => JSON.parse(text))
    .then(holder => (holder && Number.isInteger(holder.pid) && typeof holder.startedAt === 'string' ? holder : null))
    .catch(() => null)

  const staleReason = (holder) => {
    if (!holder) return 'corrupt'
    if (!isPidAlive(holder.pid)) return 'dead'
    const age = now() - Date.parse(holder.startedAt)
    if (!(age <= MAX_RUNTIME_MS)) return 'expired'
    if (holder.handoff && age > HANDOFF_MS) return 'not-adopted'
    return null
  }

  const create = (content) => fsp.writeFile(file, JSON.stringify(content), { flag: 'wx' })
    .then(() => true, (err) => { if (err.code === 'EEXIST') return false; throw err })

  /**
   * Resolves { ok: true } (with takenOver: { pid, startedAt, reason } when a stale lock was replaced) or
   * { ok: false, holder } while a live process runs an update. handoff: the server takes it for an updater.
   */
  const acquireLock = async ({ handoff = false } = {}) => {
    await fsp.mkdir(updateDir(dataDir), { recursive: true })
    const content = { id: LOCK_ID, pid, startedAt: new Date(now()).toISOString(), ...(handoff && { handoff: true }) }
    if (await create(content)) return { ok: true }
    const holder = await lockHolder()
    const reason = staleReason(holder)
    if (!reason) return { ok: false, holder }
    await fsp.unlink(file).catch(ignoreMissing)
    if (!(await create(content))) return { ok: false, holder: await lockHolder() }
    return { ok: true, takenOver: { pid: holder?.pid ?? null, startedAt: holder?.startedAt ?? null, reason } }
  }

  // Removes the lock only if this process still holds it.
  const releaseLock = async () => {
    const holder = await lockHolder()
    if (holder?.pid === pid) await fsp.unlink(file).catch(ignoreMissing)
  }

  /**
   * Takes over a hand-off lock that `fromPid` (the server that started this run) holds, keeping its start
   * time. Resolves false when the lock is missing or held by anyone else.
   */
  const adoptLock = async (fromPid) => {
    const holder = await lockHolder()
    if (!holder || holder.pid !== fromPid || !holder.handoff) return false
    await writeJsonAtomic(file, { id: LOCK_ID, pid, startedAt: holder.startedAt })
    return true
  }

  const writeStatus = (status) => writeJsonAtomic(statusFile(dataDir), { ...status, updatedAt: new Date(now()).toISOString() })

  /**
   * The last status, or null when no update ever ran. A status that still says it is running while
   * no live process holds the lock (the updater crashed or was killed) is reported as interrupted.
   */
  const readStatus = async () => {
    const status = await readJson(statusFile(dataDir), null).catch(() => null)
    if (!isActive(status)) return status
    if (!staleReason(await lockHolder())) return status
    return {
      ...status,
      state: 'failed',
      result: {
        outcome: 'failed',
        code: 'interrupted',
        message: `The updater stopped without finishing${status.pid ? ` (pid ${status.pid})` : ''}. See ${path.relative(dataDir, logFile(dataDir))} in the data directory.`
      }
    }
  }

  /** Moves the last run's log aside so update.log holds only this run. */
  const rotateLog = async () => {
    await fsp.mkdir(updateDir(dataDir), { recursive: true })
    await fsp.rename(logFile(dataDir), previousLogFile(dataDir)).catch(ignoreMissing)
  }

  return { acquireLock, releaseLock, adoptLock, lockHolder, writeStatus, readStatus, rotateLog }
}

module.exports = {
  STEPS,
  createUpdateState,
  initialStatus,
  isActive,
  newRunId,
  statusFile,
  logFile,
  previousLogFile,
  lockFile
}
