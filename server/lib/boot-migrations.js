// Startup step: applies pending core data migrations before any service module loads.
// Services read their data as soon as they are required (and the server's requires are
// synchronous), so the migrations run to completion in a child process (`node scripts/migrate.js
// --core`, the same code as `npm run migrations`) while startup waits for it. Its output goes
// straight to the server's log. A failure never throws: the caller gets { ok: false } and keeps the
// server up in a degraded mode instead of crash-looping under PM2.
const path = require('path')
const { spawnSync } = require('child_process')

const MIGRATE_SCRIPT = path.join(__dirname, '../../scripts/migrate.js')

const defaultLog = { info: console.log, warn: console.warn, error: console.error }

const describeFailure = (result) => {
  if (result.error) return `could not start: ${result.error.message}`
  if (result.signal) return `was killed by ${result.signal}`
  return `exited with code ${result.status}`
}

/** Runs the core migrations; returns { ok: true } or { ok: false, reason }. */
const runBootMigrations = ({ spawn = spawnSync, env = process.env, log = defaultLog } = {}) => {
  const result = spawn(process.execPath, [MIGRATE_SCRIPT, '--core'], { stdio: 'inherit', env })
  if (result.status === 0) return { ok: true }

  const reason = `the migration run ${describeFailure(result)}`
  log.error(`❌ Data migrations did not complete: ${reason}. The lines above say which migration failed and why.`)
  log.warn('⚠️ DEGRADED MODE: core services and plugins are not started and data APIs answer 503. Fix the cause, run "npm run migrations", then restart void-server.')
  return { ok: false, reason }
}

module.exports = { runBootMigrations, MIGRATE_SCRIPT }
