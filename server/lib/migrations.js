// Numbered data migrations. A migration is a file NNN-short-name.js exporting
// { id, description, up(ctx) }; id must equal the file name without ".js". Pending migrations run
// in numeric order, each one is recorded in data/migrations/applied.json (written atomically) once
// it succeeds, and a run stops at the first failure. A lock file (data/migrations/.lock: pid and
// start time) keeps two processes from migrating at once; runs inside one process are queued.
// Plugin migrations use the same files and ledger, with entries namespaced by plugin name.
const fs = require('fs')
const path = require('path')
const { readJson, writeJsonAtomic, updateJson, withLock } = require('./atomic-json')

const fsp = fs.promises
const FILE_PATTERN = /^(\d{3,})-[a-z0-9]+(?:-[a-z0-9]+)*\.js$/
const LEDGER_VERSION = 1
const EMPTY_LEDGER = { version: LEDGER_VERSION, applied: [] }
// An unreadable lock younger than this may be one another process is still writing.
const UNREADABLE_LOCK_GRACE_MS = 10000
const LOCK_ATTEMPTS = 3

const defaultLog = { info: console.log, warn: console.warn, error: console.error }

const migrationsDir = (dataDir) => path.join(dataDir, 'migrations')
const ledgerFile = (dataDir) => path.join(migrationsDir(dataDir), 'applied.json')
const lockFile = (dataDir) => path.join(migrationsDir(dataDir), '.lock')

// Runs fn and returns [error, value]; used where a throw is data to report, not a crash.
const attempt = (fn) => {
  try {
    return [null, fn()]
  } catch (err) {
    return [err, undefined]
  }
}

// Problem with one migration file, or null when its exports have the expected shape.
const shapeProblem = (mod, id) => {
  if (!mod || typeof mod !== 'object') return 'does not export an object'
  if (mod.id !== id) return `exports id ${JSON.stringify(mod.id)}, expected "${id}" (the file name)`
  if (typeof mod.description !== 'string' || !mod.description.trim()) return 'has no description'
  if (typeof mod.up !== 'function') return 'does not export an up(ctx) function'
  return null
}

/**
 * Loads and validates every NNN-name.js file directly in `dir` (other files and subdirectories are
 * ignored, except stray .js files, which are malformed). Returns them sorted by number. Throws one
 * error listing every malformed file and duplicate number, so nothing runs from a bad set.
 */
const loadMigrations = (dir) => {
  if (!fs.existsSync(dir)) return []
  const problems = []
  const migrations = []

  const files = fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => entry.name)
    .sort()

  for (const file of files) {
    const match = FILE_PATTERN.exec(file)
    if (!match) {
      problems.push(`${file}: name must look like 001-short-name.js`)
      continue
    }
    const id = file.slice(0, -3)
    const [loadError, mod] = attempt(() => require(path.join(dir, file)))
    if (loadError) {
      problems.push(`${file}: failed to load: ${loadError.message}`)
      continue
    }
    const problem = shapeProblem(mod, id)
    if (problem) {
      problems.push(`${file}: ${problem}`)
      continue
    }
    migrations.push({ id, number: Number(match[1]), description: mod.description, up: mod.up, file })
  }

  const byNumber = new Map()
  for (const m of migrations) byNumber.set(m.number, [...(byNumber.get(m.number) || []), m])
  for (const [number, group] of byNumber) {
    if (group.length > 1) problems.push(`duplicate migration number ${String(number).padStart(3, '0')}: ${group.map(m => m.file).join(', ')}`)
  }

  if (problems.length) {
    throw new Error(`Invalid migrations in ${dir}:\n  - ${problems.join('\n  - ')}`)
  }
  return migrations.sort((a, b) => a.number - b.number)
}

// A missing ledger is empty; a corrupt one stops everything (re-running every migration is unsafe).
const readLedger = async (dataDir) => {
  const file = ledgerFile(dataDir)
  const ledger = await readJson(file, EMPTY_LEDGER).catch((err) => {
    if (!(err instanceof SyntaxError)) throw err
    throw new Error(`Migration ledger ${file} is not valid JSON (${err.message}); repair it by hand`, { cause: err })
  })
  if (!ledger || !Array.isArray(ledger.applied)) {
    throw new Error(`Migration ledger ${file} is malformed (expected { applied: [] })`)
  }
  return ledger
}

const appliedIn = (ledger, namespace) => ledger.applied.filter(entry => entry.namespace === namespace)

const pendingOf = (migrations, ledger, namespace) => {
  const done = new Set(appliedIn(ledger, namespace).map(entry => entry.id))
  return migrations.filter(m => !done.has(m.id))
}

// --- lock --------------------------------------------------------------------------------------

// True when pid belongs to a running process. Our own pid never counts: runs inside this process
// are queued, so a lock with our pid was left by an earlier process that had the same pid.
const isAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  const [err] = attempt(() => process.kill(pid, 0))
  return !err || err.code === 'EPERM'
}

const ignoreMissing = (err) => {
  if (err.code !== 'ENOENT') throw err
}

// The current holder of the lock: { pid, startedAt }, { unreadable, ageMs }, or null when free.
const readLock = async (file) => {
  const text = await fsp.readFile(file, 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (text === null) return null
  const [, holder] = attempt(() => JSON.parse(text))
  if (holder && Number.isInteger(holder.pid)) return holder
  const stat = await fsp.stat(file).catch(() => null)
  return { unreadable: true, ageMs: stat ? Date.now() - stat.mtimeMs : Infinity }
}

const createLock = (file) => fsp.writeFile(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: 'wx' })
  .then(() => true, (err) => {
    if (err.code === 'EEXIST') return false
    throw err
  })

/** Takes data/migrations/.lock, replacing a stale one. Resolves with a release function. */
const acquireLock = async (dataDir, log = defaultLog) => {
  const file = lockFile(dataDir)
  await fsp.mkdir(path.dirname(file), { recursive: true })

  for (let tries = 0; tries < LOCK_ATTEMPTS; tries++) {
    if (await createLock(file)) return () => fsp.unlink(file).catch(ignoreMissing)

    const holder = await readLock(file)
    if (!holder) continue
    if (holder.unreadable) {
      if (holder.ageMs < UNREADABLE_LOCK_GRACE_MS) {
        throw new Error(`The migration lock ${file} is being written by another process; try again in a few seconds`)
      }
      log.warn(`⚠️ Taking over stale migration lock ${file} (unreadable)`)
    } else if (isAlive(holder.pid)) {
      throw new Error(`Another migration run holds ${file} (pid ${holder.pid}, started ${holder.startedAt}). Wait for it to finish, or delete the file if that process is not migrating.`)
    } else {
      log.warn(`⚠️ Taking over stale migration lock ${file} (pid ${holder.pid} started ${holder.startedAt} is no longer running)`)
    }
    await fsp.unlink(file).catch(ignoreMissing)
  }
  throw new Error(`Could not take the migration lock ${file}: another process keeps taking it`)
}

// --- running -----------------------------------------------------------------------------------

const applyPending = async ({ pending, dataDir, namespace, ctx, entry, appVersion, log }) => {
  const applied = []
  for (const migration of pending) {
    const name = `${namespace}:${migration.id}`
    log.info(`🔄 Running migration ${name} - ${migration.description}`)
    const started = Date.now()
    const failure = await Promise.resolve()
      .then(() => migration.up(ctx))
      .then(() => null, (err) => (err instanceof Error ? err : new Error(String(err ?? 'rejected without a reason'))))
    if (failure) {
      const error = new Error(`Migration ${name} failed: ${failure.message}`, { cause: failure })
      error.migrationId = migration.id
      error.applied = applied
      throw error
    }
    const durationMs = Date.now() - started
    await updateJson(ledgerFile(dataDir), EMPTY_LEDGER, (ledger) => ({
      ...ledger,
      version: LEDGER_VERSION,
      applied: [...ledger.applied, {
        namespace,
        id: migration.id,
        appliedAt: new Date().toISOString(),
        durationMs,
        appVersion,
        ...entry
      }]
    }))
    applied.push(migration.id)
    log.info(`✅ Applied migration ${name} (${durationMs} ms)`)
  }
  return applied
}

/**
 * Runs the pending migrations in `dir`.
 * - dataDir: data root; the ledger and lock live in <dataDir>/migrations/
 * - namespace: 'core', or the plugin name for plugin migrations
 * - context: extra ctx fields (e.g. appDir; plugins override dataDir with their own data dir)
 * - entry: extra fields stored on each ledger entry (e.g. pluginVersion)
 * - dryRun: report what would run; runs nothing and writes nothing
 * Resolves { namespace, applied, pending, dryRun }. Rejects on malformed migrations, a live lock,
 * or the first failing migration (err.migrationId, err.applied list what happened).
 */
const runMigrations = async ({
  dir, dataDir, namespace = 'core', context = {}, entry = {}, appVersion = null, log = defaultLog, dryRun = false
}) => {
  const migrations = loadMigrations(dir)
  const pendingNow = pendingOf(migrations, await readLedger(dataDir), namespace)

  if (dryRun) {
    pendingNow.forEach(m => log.info(`📋 Would run migration ${namespace}:${m.id} - ${m.description}`))
    return { namespace, dryRun: true, applied: [], pending: pendingNow.map(m => m.id) }
  }
  if (!pendingNow.length) return { namespace, dryRun: false, applied: [], pending: [] }

  return withLock(`migrations:${path.resolve(dataDir)}`, async () => {
    const release = await acquireLock(dataDir, log)
    const run = async () => {
      // Re-read under the lock: another process may have applied some meanwhile.
      const pending = pendingOf(migrations, await readLedger(dataDir), namespace)
      const ctx = { dataDir, namespace, log, readJson, writeJsonAtomic, updateJson, ...context }
      if (pending.length) await fsp.mkdir(ctx.dataDir, { recursive: true })
      const applied = await applyPending({ pending, dataDir, namespace, ctx, entry, appVersion, log })
      return { namespace, dryRun: false, applied, pending: [] }
    }
    return run().finally(release)
  })
}

/** Applied ledger entries and pending migrations for one namespace; reads only. */
const getMigrationStatus = async ({ dir, dataDir, namespace = 'core' }) => {
  const migrations = loadMigrations(dir)
  const ledger = await readLedger(dataDir)
  return {
    namespace,
    applied: appliedIn(ledger, namespace),
    pending: pendingOf(migrations, ledger, namespace).map(({ id, description }) => ({ id, description }))
  }
}

module.exports = {
  loadMigrations,
  runMigrations,
  getMigrationStatus,
  ledgerFile,
  lockFile
}
