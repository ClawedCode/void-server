// BackupService snapshot orchestration: the Neo4j export pairing, verification, retention, the
// mirror, restore with a safety snapshot, busy refusal and config validation. runBackup (the Neo4j
// export) is always stubbed; NEO4J_URI points nowhere as a second guard.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const BackupService = require('../../server/services/backup-service')
const { KEPT, tempDir, makeDataDir, listFiles } = require('./helpers/snapshot-fixture')

const mode = (file) => fs.statSync(file).mode & 0o777
const neo4jDown = async () => ({ success: false, error: 'Neo4j is not available' })

// A fake scheduler: the snapshot code only asks whether the backup job is running.
const fakeScheduler = (state = {}) => ({
  get: (id) => (id === 'backup' ? { running: Boolean(state.running), nextRun: null } : null),
  register: (def) => ({ id: def.id, enabled: def.enabled, nextRun: null }),
  unregister: () => true
})

// A fake for what runs on the published records after a restore: counts its calls
const fakeRecords = (afterRestore = async () => ({ own: 0, repinned: 0, failed: 0, skipped: null })) => {
  const records = { calls: 0, afterRestore: () => (records.calls++, afterRestore()) }
  return records
}

const makeService = async (t, { scheduler = fakeScheduler(), records = fakeRecords() } = {}) => {
  t.mock.method(console, 'log', () => {})
  const { base, dataDir } = makeDataDir()
  const service = new BackupService({ dataDir, scheduler, records })
  service.runBackup = neo4jDown
  await service.initialize()
  return { base, dataDir, service, root: service.snapshotRoot() }
}

test('snapshots live in data/backups/snapshots by default, beside the Neo4j exports', async (t) => {
  const { dataDir, service } = await makeService(t)
  assert.equal(service.snapshotRoot(), path.join(dataDir, 'backups', 'snapshots'))
  assert.deepEqual(service.config.snapshots, { path: null, keepLast: 5, keepDaily: 7, keepWeekly: 4, exclude: [] })
  assert.deepEqual(service.config.mirror, { path: null, keepLast: 5, keepDaily: 14, keepWeekly: 8 })
})

test('with Neo4j down the data snapshot is still taken and the Neo4j part is marked skipped', async (t) => {
  const { service, root } = await makeService(t)
  const result = await service.runSnapshot()
  assert.equal(result.success, true)
  assert.deepEqual(result.neo4j, { status: 'skipped', reason: 'Neo4j is not available' })
  const dir = path.join(root, result.id, 'data')
  assert.equal(fs.readFileSync(path.join(dir, 'wallets/wallets.json'), 'utf8'), KEPT['wallets/wallets.json'])
  assert.equal(fs.readFileSync(path.join(dir, '.owner-key'), 'utf8'), KEPT['.owner-key'])
  assert.ok(!fs.existsSync(path.join(root, result.id, 'neo4j')))
})

test('a Neo4j export that throws is a skip too, and frees the running flag', async (t) => {
  const { service } = await makeService(t)
  delete service.runBackup // the real one, so its own lock handling is what frees the flag
  service.backupSteps = async () => {
    assert.equal(service.isRunning, true)
    throw new Error('driver exploded')
  }
  const result = await service.runSnapshot()
  assert.equal(result.success, true)
  assert.deepEqual(result.neo4j, { status: 'skipped', reason: 'driver exploded' })
  assert.equal(service.isRunning, false)
})

test('with Neo4j up the export is copied in and named in the manifest', async (t) => {
  const { service, root } = await makeService(t)
  service.runBackup = async () => {
    const fileName = 'backup_2026-12-10T02-00-00.json'
    const file = path.join(service.config.backupPath, fileName)
    fs.mkdirSync(service.config.backupPath, { recursive: true })
    fs.writeFileSync(file, '{"metadata":{"version":"1.1"}}')
    return { success: true, fileName, path: file }
  }
  const result = await service.runSnapshot()
  assert.equal(result.neo4j.status, 'ok')
  assert.equal(result.neo4j.fileName, 'backup_2026-12-10T02-00-00.json')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, result.id, 'manifest.json'), 'utf8'))
  assert.equal(manifest.neo4j.fileName, 'backup_2026-12-10T02-00-00.json')
  assert.ok(!manifest.files.some(f => f.path.startsWith('backups/')), 'the export directory is not copied into data/')
})

test('every snapshot is verified and the result shows in the list and the status', async (t) => {
  const { service } = await makeService(t)
  const result = await service.runSnapshot()
  assert.equal(result.verification.ok, true)
  const { snapshots } = await service.listSnapshots()
  assert.equal(snapshots[0].id, result.id)
  assert.equal(snapshots[0].verified, true)
  const status = await service.getStatus()
  assert.equal(status.snapshots.last.id, result.id)
  assert.equal(status.snapshots.last.verified, true)
  assert.equal(status.snapshots.root, service.snapshotRoot())
})

test('retention runs after each verified snapshot', async (t) => {
  const { service } = await makeService(t)
  assert.equal((await service.updateConfig({ snapshots: { keepLast: 2, keepDaily: 0, keepWeekly: 0 } })).success, true)
  const ids = []
  for (let i = 0; i < 3; i++) ids.push((await service.runSnapshot()).id)
  const { snapshots } = await service.listSnapshots()
  assert.deepEqual(snapshots.map(s => s.id), [ids[2], ids[1]])
})

test('a snapshot is refused while another backup, snapshot or restore runs', async (t) => {
  const { service } = await makeService(t)
  service.isRunning = true
  const result = await service.runSnapshot()
  assert.equal(result.success, false)
  assert.equal(result.busy, true)
  assert.deepEqual((await service.listSnapshots()).snapshots, [])
})

// ---- mirror ------------------------------------------------------------------

test('a verified snapshot is mirrored; a mirror failure never fails the snapshot', async (t) => {
  const { service } = await makeService(t)
  const mirror = tempDir('void-mirror-')
  assert.equal((await service.updateConfig({ mirror: { path: mirror } })).success, true)

  const first = await service.runSnapshot()
  assert.equal(first.mirror.ok, true)
  assert.deepEqual(listFiles(path.join(mirror, first.id, 'data')), Object.keys(KEPT).sort())

  fs.rmSync(mirror, { recursive: true }) // the drive was unplugged
  const second = await service.runSnapshot()
  assert.equal(second.success, true)
  assert.equal(second.mirror.ok, false)
  assert.match(second.mirror.error, /does not exist/)
  const status = await service.getStatus()
  assert.equal(status.snapshots.last.mirror.ok, false)
  const listed = (await service.listSnapshots()).snapshots.find(s => s.id === second.id)
  assert.equal(listed.mirror.ok, false)
})

test('config validation: mirror path, snapshot path, retention counts and exclude patterns', async (t) => {
  const { base, dataDir, service, root } = await makeService(t)
  fs.mkdirSync(root, { recursive: true })
  const bad = [
    { mirror: { path: 'relative/dir' } },
    { mirror: { path: path.join(base, 'missing') } },
    { mirror: { path: dataDir } },
    { mirror: { path: path.join(dataDir, 'chats') } },
    { mirror: { path: root } },
    { snapshots: { path: 'relative' } },
    { snapshots: { path: dataDir } },
    { snapshots: { keepLast: -1 } },
    { snapshots: { keepDaily: 1.5 } },
    { snapshots: { keepWeekly: '4' } },
    { mirror: { keepLast: null } },
    { snapshots: { exclude: ['../outside'] } },
    { snapshots: { exclude: 'logs/' } },
    { snapshots: { exclude: [''] } }
  ]
  const before = JSON.parse(JSON.stringify(service.config))
  for (const update of bad) {
    const result = await service.updateConfig(update)
    assert.equal(result.success, false, JSON.stringify(update))
  }
  assert.deepEqual(service.config, before)

  const good = await service.updateConfig({ snapshots: { keepLast: 3, exclude: ['video-downloads/', '*.bak'] }, mirror: { path: tempDir('void-mirror-'), keepWeekly: 2 } })
  assert.equal(good.success, true)
  assert.equal(good.config.snapshots.keepLast, 3)
  assert.equal(good.config.snapshots.keepDaily, 7, 'unset fields keep their value')
  assert.deepEqual(good.config.snapshots.exclude, ['video-downloads/', '*.bak'])
  assert.equal(good.config.mirror.keepWeekly, 2)
  assert.equal((await service.updateConfig({ mirror: { path: null } })).config.mirror.path, null, 'the mirror can be turned off')
})

test('older backup.json files get the snapshot and mirror defaults', async (t) => {
  t.mock.method(console, 'log', () => {})
  const { dataDir } = makeDataDir()
  fs.writeFileSync(path.join(dataDir, 'backup.json'), JSON.stringify({ enabled: true, schedule: 'daily', time: '03:00', backupPath: path.join(dataDir, 'backups', 'neo4j'), retention: { keepDays: 3 } }))
  const service = new BackupService({ dataDir, scheduler: fakeScheduler() })
  await service.initialize()
  assert.equal(service.config.snapshots.keepLast, 5)
  assert.equal(service.config.mirror.path, null)
  assert.deepEqual(service.config.retention, { keepDays: 3, archiveDays: 30 })
  assert.equal(service.config.time, '03:00')
})

// ---- restore -----------------------------------------------------------------

test('a dry-run restore lists the changes and touches nothing', async (t) => {
  const { dataDir, service } = await makeService(t)
  const { id } = await service.runSnapshot()
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'newer')
  fs.rmSync(path.join(dataDir, 'wallets/wallets.json'))
  fs.writeFileSync(path.join(dataDir, 'chats/c2.json'), '{}')
  // Everything outside the snapshot store (which records the verification result)
  const userFiles = () => listFiles(dataDir).filter(f => !f.startsWith('backups/')).map(f => [f, fs.readFileSync(path.join(dataDir, f), 'utf8')])
  const before = userFiles()

  const result = await service.restoreSnapshot(id, { dryRun: true })
  assert.equal(result.dryRun, true)
  assert.deepEqual(result.add, ['wallets/wallets.json'])
  assert.deepEqual(result.update, ['chats/c1.json'])
  assert.deepEqual(result.extra, ['chats/c2.json'])
  assert.equal(result.verification.ok, true)
  assert.match(result.neo4jExport.note, /not restored automatically/i)
  assert.deepEqual(userFiles(), before)
  assert.equal((await service.listSnapshots()).snapshots.length, 1, 'no safety snapshot for a dry run')
})

test('a restore takes a safety snapshot of the current data first, then restores files with their modes', async (t) => {
  const { dataDir, service, root } = await makeService(t)
  const { id } = await service.runSnapshot()
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'newer, not in the snapshot')
  fs.chmodSync(path.join(dataDir, 'chats/c1.json'), 0o600)
  fs.rmSync(path.join(dataDir, '.owner-key'))
  fs.writeFileSync(path.join(dataDir, 'chats/c2.json'), '{}')

  const result = await service.restoreSnapshot(id, { dryRun: false })
  assert.equal(result.success, true)
  assert.equal(result.dryRun, false)
  assert.equal(result.added, 1)
  assert.equal(result.updated, 1)
  assert.equal(result.deleted, 0)
  assert.equal(result.keptExtra, 1)
  assert.equal(result.restartRecommended, true)

  // The safety snapshot holds the data as it was just before the restore
  const safety = path.join(root, result.safetySnapshotId)
  assert.ok(result.safetySnapshotId > id)
  assert.equal(fs.readFileSync(path.join(safety, 'data/chats/c1.json'), 'utf8'), 'newer, not in the snapshot')
  assert.ok(fs.existsSync(path.join(safety, 'data/chats/c2.json')))
  assert.equal(JSON.parse(fs.readFileSync(path.join(safety, 'manifest.json'), 'utf8')).reason, 'pre-restore')

  assert.equal(fs.readFileSync(path.join(dataDir, 'chats/c1.json'), 'utf8'), KEPT['chats/c1.json'])
  assert.equal(mode(path.join(dataDir, 'chats/c1.json')), 0o640)
  assert.equal(fs.readFileSync(path.join(dataDir, '.owner-key'), 'utf8'), KEPT['.owner-key'])
  assert.equal(mode(path.join(dataDir, '.owner-key')), 0o600)
  assert.ok(fs.existsSync(path.join(dataDir, 'chats/c2.json')), 'files not in the snapshot are kept')
})

test('a restore reloads the published records and reports it; a dry run does not', async (t) => {
  const records = fakeRecords(async () => ({ own: 3, repinned: 2, failed: 1, skipped: null }))
  const { service } = await makeService(t, { records })
  const { id } = await service.runSnapshot()
  await service.restoreSnapshot(id, { dryRun: true })
  assert.equal(records.calls, 0)
  const result = await service.restoreSnapshot(id, { dryRun: false })
  assert.equal(records.calls, 1)
  assert.deepEqual(result.records, { own: 3, repinned: 2, failed: 1, skipped: null })
  assert.equal(result.mergedLines, 0)
})

test('a records step that throws is reported and the restore still succeeds', async (t) => {
  const records = fakeRecords(async () => { throw new Error('log unreadable') })
  const { service } = await makeService(t, { records })
  const { id } = await service.runSnapshot()
  const result = await service.restoreSnapshot(id, { dryRun: false })
  assert.equal(result.success, true)
  assert.deepEqual(result.records, { error: 'log unreadable' })
  assert.equal(service.restoring, false)
})

test('a restore deletes files missing from the snapshot only when asked', async (t) => {
  const { dataDir, service } = await makeService(t)
  const { id } = await service.runSnapshot()
  fs.writeFileSync(path.join(dataDir, 'chats/c2.json'), '{}')
  const result = await service.restoreSnapshot(id, { dryRun: false, deleteExtra: true })
  assert.equal(result.deleted, 1)
  assert.ok(!fs.existsSync(path.join(dataDir, 'chats/c2.json')))
  assert.ok(fs.existsSync(path.join(dataDir, 'logs/server.log')), 'excluded files are left alone')
  assert.ok(fs.existsSync(path.join(service.snapshotRoot(), id)), 'the snapshot root inside data/ is left alone')
})

test('a restore is refused while a backup is running, in this service or as the scheduled job', async (t) => {
  const state = { running: false }
  const { dataDir, service } = await makeService(t, { scheduler: fakeScheduler(state) })
  const { id } = await service.runSnapshot()
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'newer')

  service.isRunning = true
  await assert.rejects(service.restoreSnapshot(id, { dryRun: false }), (err) => err.status === 409)
  service.isRunning = false
  state.running = true
  await assert.rejects(service.restoreSnapshot(id, { dryRun: false }), (err) => err.status === 409)
  assert.equal(fs.readFileSync(path.join(dataDir, 'chats/c1.json'), 'utf8'), 'newer')
})

test('a restore from a snapshot that fails verification is refused before anything changes', async (t) => {
  const { dataDir, service, root } = await makeService(t)
  const { id } = await service.runSnapshot()
  fs.writeFileSync(path.join(root, id, 'data/wallets/wallets.json'), '{"tampered":true}')
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'newer')
  await assert.rejects(service.restoreSnapshot(id, { dryRun: false }), (err) => err.status === 422 && /verification/.test(err.message))
  assert.equal(fs.readFileSync(path.join(dataDir, 'chats/c1.json'), 'utf8'), 'newer')
  assert.equal((await service.listSnapshots()).snapshots.length, 1, 'no safety snapshot either')
})

test('snapshot ids are validated before any path is built', async (t) => {
  const { service } = await makeService(t)
  for (const id of ['../..', '..%2F..', '2026-12-10T02-00-00-000Z/../../x', '.partial-2026-12-10T02-00-00-000Z', '']) {
    await assert.rejects(service.verifySnapshot(id), (err) => err.status === 400, id)
    await assert.rejects(service.restoreSnapshot(id, { dryRun: true }), (err) => err.status === 400, id)
    await assert.rejects(service.deleteSnapshot(id), (err) => err.status === 400, id)
  }
  await assert.rejects(service.verifySnapshot('2020-01-01T00-00-00-000Z'), (err) => err.status === 404)
})

// ---- scheduled job -----------------------------------------------------------

test('the scheduled backup job takes a full snapshot (data + Neo4j export)', async (t) => {
  const { service } = await makeService(t)
  const job = service.jobDefinition()
  assert.match(job.name, /snapshot/i)
  await job.run()
  const { snapshots } = await service.listSnapshots()
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].reason, 'scheduled')
  assert.equal(snapshots[0].neo4j.status, 'skipped')
})

test('a scheduled snapshot that fails is reported as a job error', async (t) => {
  const { service } = await makeService(t)
  service.dataDir = path.join(tempDir('void-gone-'), 'data') // data/ vanished
  await assert.rejects(service.jobDefinition().run(), /ENOENT|no such file/)
  assert.equal(service.isBusy(), false)
})
