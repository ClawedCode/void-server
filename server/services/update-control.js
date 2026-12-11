// Starts the self-updater (scripts/update.js) for POST /api/version/update and reads its status.
// The server takes the update lock with its own pid, announces the run in data/update/status.json, then
// runs `node scripts/update.js --detach --adopt-lock <pid> --run-id <id>`. That launcher starts the
// detached worker and exits; the worker adopts the lock and runs the steps, so it survives the restart
// it triggers. If the launcher fails, the lock is released and the status says why.
const childProcess = require('child_process')
const path = require('path')
const { createUpdateState, initialStatus, newRunId, isActive } = require('../lib/update-state')
const { DATA_DIR } = require('../utils/data-dir')

const ROOT = path.join(__dirname, '../..')
const SCRIPT = path.join(ROOT, 'scripts', 'update.js')
const LAUNCH_TIMEOUT_MS = 30000

// Resolves { code, output } once the launcher exits; never rejects.
const runLauncher = (spawn, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false })
  let output = ''
  const collect = (chunk) => { output = (output + chunk.toString()).slice(-4000) }
  child.stdout?.on('data', collect)
  child.stderr?.on('data', collect)
  const timer = setTimeout(() => child.kill(), LAUNCH_TIMEOUT_MS)
  child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, output: err.message }) })
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }) })
})

const createUpdateControl = ({
  dataDir = DATA_DIR,
  spawn = childProcess.spawn,
  pid = process.pid,
  now = Date.now,
  isPidAlive
} = {}) => {
  const state = createUpdateState({ dataDir, pid, now, ...(isPidAlive && { isPidAlive }) })

  /**
   * Resolves { started: true, id } or { started: false, reason: 'running' | 'launch-failed', error, status }.
   */
  const start = async () => {
    const lock = await state.acquireLock({ handoff: true })
    if (!lock.ok) {
      const holder = lock.holder
      return {
        started: false,
        reason: 'running',
        error: `An update is already running (pid ${holder?.pid ?? 'unknown'}, started ${holder?.startedAt ?? 'unknown'})`,
        status: await state.readStatus()
      }
    }
    if (lock.takenOver) console.log(`⚠️ Took over a stale update lock (pid ${lock.takenOver.pid}, ${lock.takenOver.reason})`)

    const id = newRunId(now)
    await state.writeStatus(initialStatus({ id, trigger: 'server', now }))
    const launched = await runLauncher(spawn, [SCRIPT, '--detach', '--adopt-lock', String(pid), '--run-id', id])
    if (launched.code === 0) return { started: true, id }

    const error = `Could not start the updater (exit ${launched.code}): ${launched.output.trim() || 'no output'}`
    await state.releaseLock()
    await state.writeStatus({
      ...initialStatus({ id, trigger: 'server', now }),
      state: 'failed',
      finishedAt: new Date(now()).toISOString(),
      result: { outcome: 'failed', code: 'launch-failed', message: error }
    })
    return { started: false, reason: 'launch-failed', error, status: await state.readStatus() }
  }

  const status = async () => {
    const current = await state.readStatus()
    return { status: current, running: isActive(current) }
  }

  return { start, status }
}

module.exports = { createUpdateControl }
