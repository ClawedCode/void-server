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
  service.legacyConfigDir = path.join(dir, 'legacy-config')
  service.legacyBackupsDir = path.join(dir, 'legacy-backups')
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
