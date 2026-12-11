const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const {
  loadMigrations,
  runMigrations,
  getMigrationStatus,
  ledgerFile,
  lockFile
} = require('../../server/lib/migrations')

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

// Silent logger that keeps every line for assertions.
const captureLog = () => {
  const lines = []
  const push = (level) => (...args) => lines.push(`${level} ${args.join(' ')}`)
  return { lines, log: { info: push('info'), warn: push('warn'), error: push('error') } }
}

// Migration whose up() appends its id to dataDir/order.txt; `body` replaces that when given.
const writeMigration = (dir, id, body) => {
  fs.mkdirSync(dir, { recursive: true })
  const up = body || `fs.appendFileSync(path.join(ctx.dataDir, 'order.txt'), '${id}\\n')`
  fs.writeFileSync(path.join(dir, `${id}.js`), [
    "const fs = require('fs')",
    "const path = require('path')",
    `module.exports = { id: '${id}', description: 'test ${id}', up: async (ctx) => { ${up} } }`
  ].join('\n'))
}

const setup = () => {
  const root = tmpDir('migrations-')
  const dir = path.join(root, 'migrations')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dir)
  fs.mkdirSync(dataDir)
  return { root, dir, dataDir, ...captureLog() }
}

const readOrder = (dataDir) => {
  const file = path.join(dataDir, 'order.txt')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []
}
const readLedger = (dataDir) => JSON.parse(fs.readFileSync(ledgerFile(dataDir), 'utf8'))

// A pid that belonged to a process that has already exited.
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid

test('runs pending migrations in numeric order and records each in the ledger', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '010-third')
  writeMigration(dir, '001-first')
  writeMigration(dir, '002-second')

  const result = await runMigrations({ dir, dataDir, appVersion: '9.9.9', log })

  assert.deepEqual(readOrder(dataDir), ['001-first', '002-second', '010-third'])
  assert.deepEqual(result.applied, ['001-first', '002-second', '010-third'])
  const ledger = readLedger(dataDir)
  assert.equal(ledger.version, 1)
  assert.deepEqual(ledger.applied.map(e => e.id), ['001-first', '002-second', '010-third'])
  for (const entry of ledger.applied) {
    assert.equal(entry.namespace, 'core')
    assert.equal(entry.appVersion, '9.9.9')
    assert.equal(typeof entry.durationMs, 'number')
    assert.ok(!Number.isNaN(Date.parse(entry.appliedAt)))
  }
})

test('orders by number, not by string, when widths differ', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '1000-later')
  writeMigration(dir, '999-earlier')
  await runMigrations({ dir, dataDir, log })
  assert.deepEqual(readOrder(dataDir), ['999-earlier', '1000-later'])
})

test('a second run is a no-op once everything is applied', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  await runMigrations({ dir, dataDir, log })
  const before = readLedger(dataDir)

  const result = await runMigrations({ dir, dataDir, log })

  assert.deepEqual(result.applied, [])
  assert.deepEqual(readOrder(dataDir), ['001-first'])
  assert.deepEqual(readLedger(dataDir), before)
})

test('ledger round-trip: status reads what a run wrote, and only new migrations run later', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  await runMigrations({ dir, dataDir, log })

  writeMigration(dir, '002-second')
  const status = await getMigrationStatus({ dir, dataDir })
  assert.deepEqual(status.applied.map(e => e.id), ['001-first'])
  assert.deepEqual(status.pending.map(m => m.id), ['002-second'])
  assert.equal(status.pending[0].description, 'test 002-second')

  const result = await runMigrations({ dir, dataDir, log })
  assert.deepEqual(result.applied, ['002-second'])
  assert.deepEqual(readOrder(dataDir), ['001-first', '002-second'])
  assert.deepEqual((await getMigrationStatus({ dir, dataDir })).pending, [])
})

test('ctx carries dataDir, a logger, the atomic JSON helpers and extra context', async () => {
  const { dir, dataDir, log, lines } = setup()
  writeMigration(dir, '001-ctx', [
    "ctx.log.info('hello from migration')",
    "await ctx.writeJsonAtomic(path.join(ctx.dataDir, 'a.json'), { n: 1 })",
    "await ctx.updateJson(path.join(ctx.dataDir, 'a.json'), {}, (cur) => ({ n: cur.n + 1 }))",
    "const a = await ctx.readJson(path.join(ctx.dataDir, 'a.json'))",
    "fs.writeFileSync(path.join(ctx.dataDir, 'seen.json'), JSON.stringify({ n: a.n, appDir: ctx.appDir, namespace: ctx.namespace }))"
  ].join('; '))

  await runMigrations({ dir, dataDir, context: { appDir: '/app/root' }, log })

  const seen = JSON.parse(fs.readFileSync(path.join(dataDir, 'seen.json'), 'utf8'))
  assert.deepEqual(seen, { n: 2, appDir: '/app/root', namespace: 'core' })
  assert.ok(lines.some(l => l.includes('hello from migration')))
})

test('stops at the first failure: the failed one is not recorded and later ones do not run', async () => {
  const { dir, dataDir, log, lines } = setup()
  writeMigration(dir, '001-ok')
  writeMigration(dir, '002-broken', "throw new Error('disk on fire')")
  writeMigration(dir, '003-never')

  await assert.rejects(runMigrations({ dir, dataDir, log }), (err) => {
    assert.match(err.message, /core:002-broken/)
    assert.match(err.message, /disk on fire/)
    assert.equal(err.migrationId, '002-broken')
    assert.deepEqual(err.applied, ['001-ok'])
    assert.equal(err.cause.message, 'disk on fire')
    return true
  })

  assert.deepEqual(readOrder(dataDir), ['001-ok'])
  assert.deepEqual(readLedger(dataDir).applied.map(e => e.id), ['001-ok'])
  assert.equal(fs.existsSync(lockFile(dataDir)), false, 'lock released after a failure')
  assert.ok(!lines.some(l => l.includes('Applied migration core:002-broken')))
})

test('a failed migration runs again on the next run and the rest follow', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-flaky', [
    "if (!fs.existsSync(path.join(ctx.dataDir, 'fixed'))) throw new Error('not yet')",
    "fs.appendFileSync(path.join(ctx.dataDir, 'order.txt'), '001-flaky\\n')"
  ].join('; '))
  writeMigration(dir, '002-after')

  await assert.rejects(runMigrations({ dir, dataDir, log }), /not yet/)
  fs.writeFileSync(path.join(dataDir, 'fixed'), '')
  const result = await runMigrations({ dir, dataDir, log })

  assert.deepEqual(result.applied, ['001-flaky', '002-after'])
  assert.deepEqual(readOrder(dataDir), ['001-flaky', '002-after'])
})

test('duplicate migration numbers are rejected before anything runs', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-one')
  writeMigration(dir, '002-two')
  writeMigration(dir, '002-also-two')

  await assert.rejects(runMigrations({ dir, dataDir, log }), /duplicate.*002/i)
  assert.deepEqual(readOrder(dataDir), [])
  assert.equal(fs.existsSync(ledgerFile(dataDir)), false)
})

test('malformed migration files are all reported and nothing runs', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-fine')
  fs.writeFileSync(path.join(dir, 'no-number.js'), "module.exports = { id: 'no-number', description: 'x', up () {} }")
  fs.writeFileSync(path.join(dir, '002-wrong-id.js'), "module.exports = { id: '002-other', description: 'x', up () {} }")
  fs.writeFileSync(path.join(dir, '003-no-up.js'), "module.exports = { id: '003-no-up', description: 'x' }")
  fs.writeFileSync(path.join(dir, '004-no-description.js'), "module.exports = { id: '004-no-description', up () {} }")
  fs.writeFileSync(path.join(dir, '005-syntax.js'), 'module.exports = {')
  fs.writeFileSync(path.join(dir, 'README.md'), 'not a migration')
  fs.mkdirSync(path.join(dir, 'lib'))
  fs.writeFileSync(path.join(dir, 'lib', 'helper.js'), 'module.exports = {}')

  await assert.rejects(runMigrations({ dir, dataDir, log }), (err) => {
    for (const name of ['no-number.js', '002-wrong-id.js', '003-no-up.js', '004-no-description.js', '005-syntax.js']) {
      assert.ok(err.message.includes(name), `error names ${name}: ${err.message}`)
    }
    assert.ok(!err.message.includes('README.md'))
    assert.ok(!err.message.includes('helper.js'))
    return true
  })
  assert.deepEqual(readOrder(dataDir), [])
  assert.equal(fs.existsSync(ledgerFile(dataDir)), false)
})

test('loadMigrations: a missing directory means no migrations', () => {
  assert.deepEqual(loadMigrations(path.join(os.tmpdir(), 'no-such-migrations-dir-xyz')), [])
})

test('holds a lock with pid and start time while running, and removes it afterwards', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-peek', [
    "const lock = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'migrations', '.lock'), 'utf8'))",
    "fs.writeFileSync(path.join(ctx.dataDir, 'lock-seen.json'), JSON.stringify(lock))"
  ].join('; '))

  await runMigrations({ dir, dataDir, log })

  const lock = JSON.parse(fs.readFileSync(path.join(dataDir, 'lock-seen.json'), 'utf8'))
  assert.equal(lock.pid, process.pid)
  assert.ok(!Number.isNaN(Date.parse(lock.startedAt)))
  assert.equal(fs.existsSync(lockFile(dataDir)), false)
})

test('a lock held by a live process makes the runner refuse without touching it', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  const held = { pid: process.ppid, startedAt: new Date().toISOString() }
  fs.mkdirSync(path.dirname(lockFile(dataDir)), { recursive: true })
  fs.writeFileSync(lockFile(dataDir), JSON.stringify(held))

  await assert.rejects(runMigrations({ dir, dataDir, log }), (err) => {
    assert.match(err.message, new RegExp(`pid ${process.ppid}`))
    assert.match(err.message, /another migration run/i)
    return true
  })
  assert.deepEqual(readOrder(dataDir), [])
  assert.deepEqual(JSON.parse(fs.readFileSync(lockFile(dataDir), 'utf8')), held)
})

test('a lock whose pid is gone is stale: it is taken over with a log line', async () => {
  const { dir, dataDir, log, lines } = setup()
  writeMigration(dir, '001-first')
  const pid = deadPid()
  fs.mkdirSync(path.dirname(lockFile(dataDir)), { recursive: true })
  fs.writeFileSync(lockFile(dataDir), JSON.stringify({ pid, startedAt: '2020-01-01T00:00:00.000Z' }))

  const result = await runMigrations({ dir, dataDir, log })

  assert.deepEqual(result.applied, ['001-first'])
  assert.ok(lines.some(l => l.startsWith('warn') && l.includes('stale') && l.includes(`pid ${pid}`)), lines.join('\n'))
  assert.equal(fs.existsSync(lockFile(dataDir)), false)
})

test('a lock carrying our own pid is stale (pid reused after a restart)', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  fs.mkdirSync(path.dirname(lockFile(dataDir)), { recursive: true })
  fs.writeFileSync(lockFile(dataDir), JSON.stringify({ pid: process.pid, startedAt: '2020-01-01T00:00:00.000Z' }))

  const result = await runMigrations({ dir, dataDir, log })
  assert.deepEqual(result.applied, ['001-first'])
})

test('an old unreadable lock file is treated as stale', async () => {
  const { dir, dataDir, log, lines } = setup()
  writeMigration(dir, '001-first')
  fs.mkdirSync(path.dirname(lockFile(dataDir)), { recursive: true })
  fs.writeFileSync(lockFile(dataDir), '')
  const old = new Date(Date.now() - 60 * 1000)
  fs.utimesSync(lockFile(dataDir), old, old)

  const result = await runMigrations({ dir, dataDir, log })
  assert.deepEqual(result.applied, ['001-first'])
  assert.ok(lines.some(l => l.startsWith('warn') && l.includes('stale')))
})

test('a fresh unreadable lock file may still be being written, so the runner refuses', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  fs.mkdirSync(path.dirname(lockFile(dataDir)), { recursive: true })
  fs.writeFileSync(lockFile(dataDir), '')

  await assert.rejects(runMigrations({ dir, dataDir, log }), /being written/)
  assert.deepEqual(readOrder(dataDir), [])
})

test('runs in the same process are serialized instead of refusing each other', async () => {
  const { root, dataDir, log } = setup()
  const a = path.join(root, 'a')
  const b = path.join(root, 'b')
  writeMigration(a, '001-a')
  writeMigration(b, '001-b')

  const [ra, rb] = await Promise.all([
    runMigrations({ dir: a, dataDir, log }),
    runMigrations({ dir: b, dataDir, namespace: 'void-plugin-b', log })
  ])
  assert.deepEqual(ra.applied, ['001-a'])
  assert.deepEqual(rb.applied, ['001-b'])
  assert.equal(readLedger(dataDir).applied.length, 2)
})

test('dry run lists pending migrations without running them or writing anything', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  writeMigration(dir, '002-second')

  const result = await runMigrations({ dir, dataDir, log, dryRun: true })

  assert.equal(result.dryRun, true)
  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.pending, ['001-first', '002-second'])
  assert.deepEqual(readOrder(dataDir), [])
  assert.equal(fs.existsSync(path.join(dataDir, 'migrations')), false)
})

test('dry run still rejects malformed migrations', async () => {
  const { dir, dataDir, log } = setup()
  fs.writeFileSync(path.join(dir, 'bad.js'), 'module.exports = {}')
  await assert.rejects(runMigrations({ dir, dataDir, log, dryRun: true }), /bad\.js/)
})

test('status on a fresh data dir lists everything as pending and writes nothing', async () => {
  const { dir, dataDir } = setup()
  writeMigration(dir, '001-first')
  const status = await getMigrationStatus({ dir, dataDir })
  assert.equal(status.namespace, 'core')
  assert.deepEqual(status.applied, [])
  assert.deepEqual(status.pending.map(m => m.id), ['001-first'])
  assert.equal(fs.existsSync(path.join(dataDir, 'migrations')), false)
})

test('plugin migrations are namespaced: the same id in core and a plugin are tracked separately', async () => {
  const { root, dataDir, log } = setup()
  const coreDir = path.join(root, 'core')
  const pluginDir = path.join(root, 'plugin')
  const pluginData = path.join(dataDir, 'void-plugin-demo')
  writeMigration(coreDir, '001-setup')
  writeMigration(pluginDir, '001-setup')
  fs.mkdirSync(pluginData)

  await runMigrations({ dir: coreDir, dataDir, log })
  const pluginStatus = await getMigrationStatus({ dir: pluginDir, dataDir, namespace: 'void-plugin-demo' })
  assert.deepEqual(pluginStatus.pending.map(m => m.id), ['001-setup'], 'core entry does not count for the plugin')

  const result = await runMigrations({
    dir: pluginDir,
    dataDir,
    namespace: 'void-plugin-demo',
    context: { dataDir: pluginData },
    entry: { pluginVersion: '1.2.3' },
    log
  })

  assert.deepEqual(result.applied, ['001-setup'])
  assert.deepEqual(readOrder(pluginData), ['001-setup'], 'plugin ctx.dataDir is the plugin data dir')
  const ledger = readLedger(dataDir)
  assert.deepEqual(ledger.applied.map(e => `${e.namespace}:${e.id}`), ['core:001-setup', 'void-plugin-demo:001-setup'])
  assert.equal(ledger.applied[1].pluginVersion, '1.2.3')
  assert.deepEqual((await getMigrationStatus({ dir: coreDir, dataDir })).applied.map(e => e.namespace), ['core'])
})

test('a corrupt ledger stops the run with the file named, and is never overwritten', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-first')
  fs.mkdirSync(path.dirname(ledgerFile(dataDir)), { recursive: true })
  fs.writeFileSync(ledgerFile(dataDir), '{ not json')

  await assert.rejects(runMigrations({ dir, dataDir, log }), (err) => {
    assert.ok(err.message.includes(ledgerFile(dataDir)), err.message)
    assert.match(err.message, /not valid JSON/)
    return true
  })
  await assert.rejects(getMigrationStatus({ dir, dataDir }), /not valid JSON/)
  assert.deepEqual(readOrder(dataDir), [])
  assert.equal(fs.readFileSync(ledgerFile(dataDir), 'utf8'), '{ not json')
})

test('a migration that throws a non-Error is still reported with its value', async () => {
  const { dir, dataDir, log } = setup()
  writeMigration(dir, '001-throws-string', "throw 'plain string'")
  await assert.rejects(runMigrations({ dir, dataDir, log }), /core:001-throws-string failed: plain string/)
})
