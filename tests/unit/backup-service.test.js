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
childProcess.exec = realExec

const tempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

// A service whose config/history live in a temp dir instead of ./data.
const makeService = () => {
  const dir = tempDir('backup-service-')
  const service = new BackupService()
  service.configDir = dir
  service.configFile = path.join(dir, 'backup.json')
  service.historyFile = path.join(dir, 'backup-history.json')
  return { service, dir }
}

test('runMaintenance compresses old backups with zlib, never a shell', async () => {
  const { service } = makeService()
  const backupDir = tempDir('backup-files-')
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
  const backupDir = tempDir('backup-files-')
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
  const backupPath = path.join(tempDir('backup-target-'), 'nested', 'neo4j')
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
  const scheduler = createScheduler({ dir: tempDir('backup-scheduler-'), log: () => {} })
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
