const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const childProcess = require('child_process')

// Record any shell use; must be installed before the service captures child_process.exec.
const shellCalls = []
const realExec = childProcess.exec
childProcess.exec = (cmd, ...rest) => {
  shellCalls.push(cmd)
  const cb = rest.find(a => typeof a === 'function')
  if (cb) cb(null, '', '')
}
const BackupService = require('../../server/services/backup-service')
const { tmpDir } = require('./helpers/tmp-dir')
childProcess.exec = realExec


// A service whose config/history live in a temp dir instead of ./data.
const makeService = () => {
  const dir = tmpDir('backup-service-')
  const service = new BackupService()
  service.configDir = dir
  service.configFile = path.join(dir, 'backup.json')
  service.historyFile = path.join(dir, 'backup-history.json')
  return { service, dir }
}

test('runMaintenance compresses old backups with zlib, never a shell', async () => {
  const { service } = makeService()
  const backupDir = tmpDir('backup-files-')
  const name = 'backup_$(touch pwned)".json'
  const filePath = path.join(backupDir, name)
  const content = JSON.stringify({ metadata: { version: '1.1' }, memories: [1, 2, 3] })
  fs.writeFileSync(filePath, content)
  const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
  fs.utimesSync(filePath, old, old)

  service.config = {
    backupPath: backupDir,
    retention: { keepDays: 7, archiveDays: 30 },
    compression: { enabled: true, afterDays: 7 }
  }
  await service.runMaintenance()

  assert.deepEqual(shellCalls, [])
  assert.equal(fs.existsSync(filePath), false, 'original removed like gzip does')
  const gz = fs.readFileSync(`${filePath}.gz`)
  assert.equal(zlib.gunzipSync(gz).toString('utf8'), content)
  // gzip keeps the source mtime, so retention keeps counting from the backup's creation
  assert.equal(Math.round(fs.statSync(`${filePath}.gz`).mtimeMs / 1000), Math.round(old.getTime() / 1000))
})

test('runMaintenance leaves recent backups uncompressed', async () => {
  const { service } = makeService()
  const backupDir = tmpDir('backup-files-')
  const filePath = path.join(backupDir, 'backup_recent.json')
  fs.writeFileSync(filePath, '{}')
  service.config = {
    backupPath: backupDir,
    retention: { keepDays: 7, archiveDays: 30 },
    compression: { enabled: true, afterDays: 7 }
  }
  await service.runMaintenance()
  assert.equal(fs.existsSync(filePath), true)
  assert.equal(fs.existsSync(`${filePath}.gz`), false)
})

test('updateConfig rejects relative, non-string and NUL-containing backup paths', async () => {
  const { service } = makeService()
  await service.initialize()
  const before = JSON.parse(JSON.stringify(service.config))
  for (const backupPath of ['backups/neo4j', './x', '../../etc', 42, '', `${os.tmpdir()}/a\0b`]) {
    const result = await service.updateConfig({ backupPath })
    assert.equal(result.success, false, JSON.stringify(backupPath))
    assert.match(result.error, /backupPath/)
  }
  assert.deepEqual(service.config, before)
  assert.deepEqual(JSON.parse(fs.readFileSync(service.configFile, 'utf8')), before)
})

test('updateConfig accepts an absolute backup path and creates it', async () => {
  const { service } = makeService()
  await service.initialize()
  const backupPath = path.join(tmpDir('backup-target-'), 'nested', 'neo4j')
  const result = await service.updateConfig({ backupPath })
  assert.equal(result.success, true)
  assert.equal(result.config.backupPath, backupPath)
  assert.equal(fs.statSync(backupPath).isDirectory(), true)
})

test('updateConfig keeps only known keys and nested fields', async () => {
  const { service } = makeService()
  await service.initialize()
  const result = await service.updateConfig({
    schedule: 'weekly',
    time: '03:30',
    enabled: true,
    evil: 'x',
    isRunning: true,
    retention: { keepDays: 3, junk: 1 },
    compression: { enabled: false, other: 'y' }
  })
  assert.equal(result.success, true)
  const saved = JSON.parse(fs.readFileSync(service.configFile, 'utf8'))
  for (const config of [service.config, saved]) {
    assert.equal(config.schedule, 'weekly')
    assert.equal(config.time, '03:30')
    assert.equal(config.enabled, false, 'enabled changes only through toggle')
    assert.equal('evil' in config, false)
    assert.equal('isRunning' in config, false)
    assert.deepEqual(config.retention, { keepDays: 3, archiveDays: 30 })
    assert.deepEqual(config.compression, { enabled: false, afterDays: 7 })
  }
  assert.equal(service.isRunning, false)
})

test('updateConfig rejects malformed schedule, time and day counts', async () => {
  const { service } = makeService()
  await service.initialize()
  for (const updates of [
    { schedule: 'every-second' },
    { time: '25:99' },
    { time: 'noon' },
    { retention: { keepDays: -1 } },
    { retention: { archiveDays: 'many' } },
    { compression: { afterDays: null } },
    { compression: { enabled: 'yes' } },
    { retention: 'all' }
  ]) {
    const result = await service.updateConfig(updates)
    assert.equal(result.success, false, JSON.stringify(updates))
  }
})

// ---- scheduled backups ----------------------------------------------------

const { createScheduler } = require('../../server/services/scheduler')

// A backup service wired to its own started scheduler in a temp dir.
const makeScheduled = async (t) => {
  const scheduler = createScheduler({ dir: tmpDir('backup-scheduler-'), log: () => {} })
  await scheduler.start()
  t.after(() => scheduler.stop({ timeoutMs: 100 }))
  t.mock.method(console, 'log', () => {})
  const { service } = makeService()
  service.scheduler = scheduler
  await service.initialize()
  return { service, scheduler }
}

test('the backup schedule config maps onto a scheduler job', async (t) => {
  const { service, scheduler } = await makeScheduled(t)
  await service.startSchedule()
  let job = scheduler.get('backup')
  assert.equal(job.trigger, '0 2 * * *', 'default: daily at 02:00')
  assert.equal(job.enabled, false)
  assert.equal(job.scheduleEditable, false)
  assert.equal(job.owner, 'core')

  for (const [schedule, time, trigger] of [['hourly', '02:15', '15 * * * *'], ['daily', '23:05', '5 23 * * *'], ['weekly', '03:30', '30 3 * * 0'], ['manual', '02:00', 'manual']]) {
    const result = await service.updateConfig({ schedule, time })
    assert.equal(result.success, true)
    job = scheduler.get('backup')
    assert.equal(job.trigger, trigger, schedule)
  }
})

test('toggle enables the job and shows its next run in the backup status', async (t) => {
  const { service, scheduler } = await makeScheduled(t)
  await service.startSchedule()
  await service.toggle(true)
  assert.equal(scheduler.get('backup').enabled, true)
  assert.ok(scheduler.get('backup').nextRun)
  assert.equal((await service.getStatus()).nextRun, scheduler.get('backup').nextRun)

  await service.toggle(false)
  assert.equal(scheduler.get('backup').enabled, false, 'stays registered, just disabled')
  assert.equal(scheduler.get('backup').nextRun, null)
  assert.equal((await service.getStatus()).nextRun, null)
})

test('toggling the backup job from the jobs API writes through to backup.json', async (t) => {
  const { service, scheduler } = await makeScheduled(t)
  await service.startSchedule()
  await scheduler.update('backup', { enabled: true })
  assert.equal(service.config.enabled, true)
  assert.equal(JSON.parse(fs.readFileSync(service.configFile, 'utf8')).enabled, true)
  await assert.rejects(scheduler.update('backup', { schedule: 'every 1h' }), (err) => err.status === 400)
})

test('a failed scheduled backup is recorded as a job error', async (t) => {
  const { service, scheduler } = await makeScheduled(t)
  service.runSnapshot = async () => ({ success: false, error: 'No space left on device' })
  await service.startSchedule()
  const { done } = await scheduler.runNow('backup')
  await done
  assert.equal(scheduler.get('backup').lastResult, 'error')
  assert.equal(scheduler.get('backup').lastError, 'No space left on device')
})

test('the scheduled job passes its own run through the busy check', async (t) => {
  const { service, scheduler } = await makeScheduled(t)
  let options = null
  service.runSnapshot = async (opts) => { options = opts; return { success: true } }
  await service.startSchedule()
  const { done } = await scheduler.runNow('backup')
  await done
  assert.deepEqual(options, { reason: 'scheduled', fromJob: true })
  assert.equal(scheduler.get('backup').lastResult, 'ok')
})

test('stopSchedule removes the backup job', async (t) => {
  const { service, scheduler } = await makeScheduled(t)
  await service.startSchedule()
  await service.stopSchedule()
  assert.equal(scheduler.get('backup'), null)
})

// Older installs stored a cron expression in backup.json's schedule; it keeps its meaning.
test('scheduleFromConfig maps named schedules and honours a stored cron expression', () => {
  const { scheduleFromConfig } = require('../../server/services/backup-service')
  assert.deepEqual(scheduleFromConfig({ schedule: 'daily', time: '02:30' }), { type: 'cron', cron: '30 2 * * *' })
  assert.deepEqual(scheduleFromConfig({ schedule: '0 0 * * *', time: '02:00' }), { type: 'cron', cron: '0 0 * * *' })
  assert.deepEqual(scheduleFromConfig({ schedule: 'manual', time: '02:00' }), { type: 'manual' })
  assert.deepEqual(scheduleFromConfig({ schedule: 'not a schedule', time: '02:00' }), { type: 'manual' })
})

// ---- Neo4j export runs ----------------------------------------------------

const { fakeNeo4j } = require('./helpers/fake-neo4j')
const { getNeo4jService } = require('../../server/services/neo4j-service')

const GRAPH = {
  nodes: { User: [{ handle: 'alice' }], Memory: [{ id: 'm1' }], FederationPeer: [{ serverId: 'p1' }, { serverId: 'p2' }] },
  rels: { TRUSTS: [['p1', 'p2', {}]] }
}

// A service on a fake graph, with its exports in a temp dir that holds one archive past retention.
const makeExporter = async (t, graph = GRAPH) => {
  t.mock.method(console, 'log', () => {})
  const { service } = makeService()
  service.neo4j = fakeNeo4j(graph)
  await service.initialize()
  const backupPath = tmpDir('backup-exports-')
  const oldArchive = path.join(backupPath, 'backup_old.json.gz')
  fs.writeFileSync(oldArchive, zlib.gzipSync('{}'))
  const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)
  fs.utimesSync(oldArchive, old, old)
  service.config.backupPath = backupPath
  return { service, backupPath, oldArchive }
}

const exportsIn = (dir) => fs.readdirSync(dir).filter(f => f.endsWith('.json'))

test('runBackup exports every section through the shared service and leaves it open', async (t) => {
  const { service, backupPath, oldArchive } = await makeExporter(t)
  const result = await service.runBackup()
  assert.equal(result.success, true)
  assert.equal(service.isRunning, false)
  assert.equal(service.neo4j.closed, 0, 'the shared driver stays open')
  assert.deepEqual(exportsIn(backupPath), [result.fileName])
  const data = JSON.parse(fs.readFileSync(result.path, 'utf8'))
  assert.deepEqual(data.trusts, [{ fromServerId: 'p1', toServerId: 'p2' }])
  assert.equal(result.stats.federationPeers, 2)
  assert.equal(fs.existsSync(oldArchive), false, 'maintenance ran after a good export')
  assert.equal((await service.getBackupHistory()).backups[0].success, true)

  assert.equal(new BackupService().graph(), getNeo4jService(), 'defaults to the shared Neo4j service')
})

test('a failed export query fails the backup, writes nothing and prunes nothing', async (t) => {
  const { service, backupPath, oldArchive } = await makeExporter(t, { ...GRAPH, failRead: 'n:Memory' })
  const result = await service.runBackup()
  assert.equal(result.success, false)
  assert.match(result.error, /read failed/)
  assert.equal(service.isRunning, false)
  assert.deepEqual(exportsIn(backupPath), [])
  assert.deepEqual(fs.readdirSync(backupPath).filter(f => f.endsWith('.tmp')), [])
  assert.equal(fs.existsSync(oldArchive), true, 'older archives kept')
  const [entry] = (await service.getBackupHistory()).backups
  assert.equal(entry.success, false)
})

test('Neo4j being down fails the backup without touching older archives', async (t) => {
  const { service, oldArchive } = await makeExporter(t, { available: false })
  const result = await service.runBackup()
  assert.equal(result.success, false)
  assert.equal(result.error, 'Neo4j is not available')
  assert.equal(fs.existsSync(oldArchive), true)
})

test('runBackup releases the lock when a step throws', async (t) => {
  const { service } = await makeExporter(t)
  service.runMaintenance = async () => { throw new Error('disk gone') }
  await assert.rejects(service.runBackup(), /disk gone/)
  assert.equal(service.isRunning, false)
  assert.equal(service.isBusy(), false)
})

test('a second manual backup is refused while one runs', async (t) => {
  const { service, backupPath } = await makeExporter(t, { ...GRAPH, readDelay: 20 })
  const first = service.runBackup()
  const second = await service.runBackup()
  assert.deepEqual(second, { success: false, busy: true, error: 'A Neo4j backup is in progress' })
  assert.equal((await first).success, true)
  assert.equal(exportsIn(backupPath).length, 1)

  service.snapshotRunning = true
  assert.equal((await service.runBackup()).busy, true, 'refused during a snapshot')
  assert.equal((await service.runBackup({ inSnapshot: true })).success, true, 'the snapshot\'s own export runs')
})

test('restoreBackup restores an older export and is refused while busy', async (t) => {
  const { service } = await makeExporter(t)
  const legacy = { metadata: { version: '1.1' }, users: [{ handle: 'alice' }], memories: [{ id: 'm1' }], mentions: [{ memoryId: 'm1', userHandle: 'alice' }] }
  const result = await service.restoreBackup(legacy)
  assert.equal(result.success, true)
  assert.equal(result.stats.users, 1)
  assert.equal(result.stats.mentions, 1)
  assert.equal(result.stats.federationPeers, 0)
  assert.equal(service.restoring, false)

  service.isRunning = true
  const busy = await service.restoreBackup(legacy)
  assert.equal(busy.busy, true)
  assert.equal(busy.success, false)
  service.isRunning = false

  service.graph = () => { throw new Error('no graph') }
  await assert.rejects(service.restoreBackup(legacy), /no graph/)
  assert.equal(service.restoring, false, 'the lock is released after a throw')
})

test('restoreFromFile reads gzipped exports', async (t) => {
  const { service, backupPath } = await makeExporter(t)
  fs.writeFileSync(path.join(backupPath, 'backup_x.json.gz'), zlib.gzipSync(JSON.stringify({ metadata: {}, users: [{ handle: 'bob' }] })))
  const result = await service.restoreFromFile('backup_x.json.gz')
  assert.equal(result.success, true)
  assert.equal(result.stats.users, 1)
  await assert.rejects(service.restoreFromFile('backup_missing.json'), { status: 404, message: 'Backup file not found: backup_missing.json' })
})

test('restoreBackup with Neo4j down reports it as the error', async (t) => {
  const { service } = await makeExporter(t, { available: false })
  const result = await service.restoreBackup({ metadata: {} })
  assert.equal(result.success, false)
  assert.equal(result.error, BackupService.NEO4J_UNAVAILABLE)
  assert.deepEqual(result.errors, [BackupService.NEO4J_UNAVAILABLE])
})

// ---- health check -----------------------------------------------------------

// A graph that answers each count query from `counts` (keyed by a fragment of the query) or rejects
const countingGraph = (counts, { fail = null } = {}) => ({
  reads: [],
  isAvailable: async () => true,
  async read(cypher) {
    this.reads.push(cypher)
    if (fail && cypher.includes(fail)) throw new Error('count query timed out')
    const [, count] = Object.entries(counts).find(([fragment]) => cypher.includes(fragment))
    return [{ count: { toNumber: () => count } }]
  }
})

test('runHealthCheck counts each relationship once with a directed match', async () => {
  const { service } = makeService()
  service.neo4j = countingGraph({ 'm:Memory': 5, 'u:User': 2, '[r]': 3 })
  const result = await service.runHealthCheck()
  assert.deepEqual(result, { success: true, healthy: true, stats: { memories: 5, users: 2, relationships: 3 } })
  assert.ok(service.neo4j.reads.includes('MATCH ()-[r]->() RETURN count(r) as count'))
})

test('runHealthCheck reports a failed count query as unhealthy instead of a zero count', async () => {
  const { service } = makeService()
  service.neo4j = countingGraph({ 'm:Memory': 5, 'u:User': 2, '[r]': 3 }, { fail: '[r]' })
  const result = await service.runHealthCheck()
  assert.equal(result.success, false)
  assert.equal(result.healthy, false)
  assert.equal(result.error, 'count query timed out')
  assert.match(result.message, /count query timed out/)
  assert.equal(result.stats, undefined)
})

test('runHealthCheck with Neo4j down is unhealthy', async () => {
  const { service } = makeService()
  service.neo4j = { isAvailable: async () => false }
  assert.deepEqual(await service.runHealthCheck(), { success: false, healthy: false, message: 'Neo4j is not available' })
})
