// Full snapshots of data/: excludes, manifest, hard-link reuse, modes, atomicity, retention, verify,
// restore and the mirror. Every test builds a synthetic data/ in a temp dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const snaps = require('../../server/services/backup-snapshots')
const { KEPT, JUNK, tempDir, writeFiles, makeDataDir, listFiles } = require('./helpers/snapshot-fixture')

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const mode = (file) => fs.statSync(file).mode & 0o777

// A clock that advances one second per call, so each snapshot gets its own id.
const clock = (start = Date.parse('2026-12-10T02:00:00.000Z')) => {
  let t = start
  return () => { const value = t; t += 1000; return value }
}

const take = (dataDir, root, options = {}) => snaps.createSnapshot({
  dataDir,
  root,
  neo4j: { status: 'skipped', reason: 'not part of this test' },
  appVersion: '0.0.0-test',
  ...options
})

// ---- ids -------------------------------------------------------------------

test('snapshot ids are UTC timestamps and nothing else', () => {
  const id = snaps.snapshotIdFor(new Date('2026-12-10T02:03:04.005Z'))
  assert.equal(id, '2026-12-10T02-03-04-005Z')
  assert.equal(snaps.isSnapshotId(id), true)
  for (const bad of ['', '..', '../x', `${id}/..`, `${id}/../../etc`, '.partial-' + id, 'latest', `${id} `, '2026-12-10T02-03-04Z', '2026-12-10T02:03:04.005Z', null, 42, 'a'.repeat(200)]) {
    assert.equal(snaps.isSnapshotId(bad), false, String(bad))
    assert.throws(() => snaps.assertSnapshotId(bad), (err) => err.status === 400, String(bad))
  }
})

// ---- excludes --------------------------------------------------------------

test('exclude patterns: basename anywhere, anchored with a slash, trailing slash for directories', () => {
  const excluded = snaps.compileExcludes(['*.log', 'node_modules/', '/neo4j/', 'ipfs/temp/', 'migrations/.lock'])
  assert.equal(excluded('debug.log', false), true)
  assert.equal(excluded('plugins/x/out.log', false), true)
  assert.equal(excluded('plugins/x/node_modules', true), true)
  assert.equal(excluded('node_modules', false), false, 'a file named like a directory pattern stays')
  assert.equal(excluded('neo4j', true), true)
  assert.equal(excluded('neo4j.json', false), false)
  assert.equal(excluded('plugins/x/neo4j', true), false, 'anchored patterns match only at the data root')
  assert.equal(excluded('ipfs/temp', true), true)
  assert.equal(excluded('ipfs/pins.json', false), false)
  assert.equal(excluded('migrations/.lock', false), true)
  assert.equal(excluded('migrations/applied.json', false), false)
})

test('the default exclude list is explicit', () => {
  assert.deepEqual(snaps.DEFAULT_EXCLUDES, [
    'logs/', '*.log',
    'cache/', '.cache/',
    'tmp/', 'temp/', '*.tmp', '*.swp', '.DS_Store',
    'node_modules/',
    '/backups/',
    '/scheduler/locks/', '/migrations/.lock',
    '/neo4j/', '/ipfs/temp/', '/ipfs/blocks/', '/ipfs/datastore/', '/models/models/',
    'Cache/', 'Code Cache/', 'GPUCache/', 'ShaderCache/', 'GrShaderCache/', 'GraphiteDawnCache/', 'DawnCache/', 'CacheStorage/', 'component_crx_cache/', 'Singleton*'
  ])
})

test('a snapshot keeps user data and leaves out logs, caches, temp files, dependencies, backups and service stores', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { 'video-downloads/big.mp4': 'video' })
  const root = path.join(base, 'snapshots')
  const result = await take(dataDir, root, { exclude: ['video-downloads/'] })
  assert.equal(result.success, true)

  const manifest = JSON.parse(fs.readFileSync(path.join(root, result.id, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.files.map(f => f.path).sort(), Object.keys(KEPT).sort())
  assert.deepEqual(listFiles(path.join(root, result.id, 'data')), Object.keys(KEPT).sort())
  for (const junk of Object.keys(JUNK)) assert.ok(!manifest.files.some(f => f.path === junk), junk)
  assert.ok(manifest.excludes.includes('video-downloads/'))
})

test('a snapshot root inside data/ is never included in itself', async () => {
  const { dataDir } = makeDataDir()
  const root = path.join(dataDir, 'custom', 'snaps')
  const first = await take(dataDir, root, { now: clock() })
  const second = await take(dataDir, root, { now: clock(Date.parse('2026-12-11T02:00:00.000Z')) })
  assert.equal(second.success, true)
  for (const id of [first.id, second.id]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, id, 'manifest.json'), 'utf8'))
    assert.ok(!manifest.files.some(f => f.path.startsWith('custom/')), id)
  }
  assert.deepEqual(listFiles(path.join(root, second.id, 'data')), Object.keys(KEPT).sort())
})

test('extra absolute exclude paths (the Neo4j export dir, the mirror) are skipped', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { 'exports/neo4j/backup_1.json': '{}', 'exports/keep.json': '{}' })
  const result = await take(dataDir, path.join(base, 'snapshots'), { excludePaths: [path.join(dataDir, 'exports', 'neo4j')] })
  const manifest = JSON.parse(fs.readFileSync(path.join(base, 'snapshots', result.id, 'manifest.json'), 'utf8'))
  assert.ok(manifest.files.some(f => f.path === 'exports/keep.json'))
  assert.ok(!manifest.files.some(f => f.path.startsWith('exports/neo4j')))
})

test('symlinks in data/ are recorded as skipped, never followed', async () => {
  const { base, dataDir } = makeDataDir()
  const outside = tempDir('void-outside-')
  fs.writeFileSync(path.join(outside, 'private.txt'), 'outside data')
  fs.symlinkSync(outside, path.join(dataDir, 'linked-dir'))
  fs.symlinkSync(path.join(outside, 'private.txt'), path.join(dataDir, 'linked-file'))
  const result = await take(dataDir, path.join(base, 'snapshots'))
  const manifest = JSON.parse(fs.readFileSync(path.join(base, 'snapshots', result.id, 'manifest.json'), 'utf8'))
  assert.ok(!manifest.files.some(f => f.path.startsWith('linked')))
  assert.deepEqual(manifest.skipped.map(s => s.path).sort(), ['linked-dir', 'linked-file'])
})

// ---- manifest --------------------------------------------------------------

test('the manifest lists every file with size, mode, mtime and SHA-256, plus version, time, Neo4j export and totals', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const exportFile = path.join(base, 'backup_2026-12-10T02-00-00.json')
  fs.writeFileSync(exportFile, '{"metadata":{"version":"1.1"},"memories":[]}')
  const result = await take(dataDir, root, {
    now: clock(),
    neo4j: { status: 'ok', path: exportFile, fileName: path.basename(exportFile) },
    reason: 'manual'
  })
  const dir = path.join(root, result.id)
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))

  assert.equal(manifest.id, result.id)
  assert.equal(manifest.id, '2026-12-10T02-00-00-000Z')
  assert.equal(manifest.appVersion, '0.0.0-test')
  assert.equal(manifest.createdAt, '2026-12-10T02:00:00.000Z')
  assert.equal(manifest.reason, 'manual')
  for (const entry of manifest.files) {
    const source = path.join(dataDir, entry.path)
    assert.equal(entry.sha256, sha256(source), entry.path)
    assert.equal(entry.size, fs.statSync(source).size, entry.path)
    assert.equal(entry.mtimeMs, fs.statSync(source).mtimeMs, entry.path)
    assert.equal(entry.mode, (fs.statSync(source).mode & 0o777).toString(8).padStart(4, '0'), entry.path)
    assert.equal(sha256(path.join(dir, 'data', entry.path)), entry.sha256, entry.path)
  }
  assert.equal(manifest.files.find(f => f.path === '.owner-key').mode, '0600')
  assert.equal(manifest.files.find(f => f.path === 'chats/c1.json').mode, '0640')

  assert.deepEqual(manifest.neo4j, {
    status: 'ok',
    fileName: 'backup_2026-12-10T02-00-00.json',
    size: fs.statSync(exportFile).size,
    sha256: sha256(exportFile)
  })
  assert.equal(sha256(path.join(dir, 'neo4j', 'backup_2026-12-10T02-00-00.json')), sha256(exportFile))

  const bytes = manifest.files.reduce((sum, f) => sum + f.size, 0)
  assert.deepEqual(manifest.totals, { files: Object.keys(KEPT).length, bytes, linked: 0, copied: Object.keys(KEPT).length, skipped: 0 })
  assert.equal(manifest.verification.ok, true)
})

// ---- hard links --------------------------------------------------------------

test('unchanged files are hard-linked to the previous snapshot; changed files are copied', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const now = clock()
  const first = await take(dataDir, root, { now })
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), '{"id":"c1","messages":["changed"]}')
  const second = await take(dataDir, root, { now })

  const count = Object.keys(KEPT).length
  assert.equal(second.totals.linked, count - 1)
  assert.equal(second.totals.copied, 1)
  const ino = (id, rel) => fs.statSync(path.join(root, id, 'data', rel)).ino
  assert.equal(ino(first.id, 'wallets/wallets.json'), ino(second.id, 'wallets/wallets.json'))
  assert.equal(ino(first.id, '.owner-key'), ino(second.id, '.owner-key'))
  assert.notEqual(ino(first.id, 'chats/c1.json'), ino(second.id, 'chats/c1.json'))
  assert.match(fs.readFileSync(path.join(root, first.id, 'data/chats/c1.json'), 'utf8'), /"messages":\[\]/, 'the old snapshot keeps its content')
})

test('a file with the same size and mtime but different content is copied, not linked', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const now = clock()
  const file = path.join(dataDir, 'secrets.json')
  const { mtime } = fs.statSync(file)
  const first = await take(dataDir, root, { now })
  fs.writeFileSync(file, KEPT['secrets.json'].replace('"version":1', '"version":2'))
  fs.utimesSync(file, mtime, mtime)
  assert.equal(fs.statSync(file).size, KEPT['secrets.json'].length)
  const second = await take(dataDir, root, { now })
  assert.notEqual(fs.statSync(path.join(root, first.id, 'data/secrets.json')).ino, fs.statSync(path.join(root, second.id, 'data/secrets.json')).ino)
  assert.equal(second.totals.copied, 1)
})

test('when hard-linking fails (another filesystem) files are copied instead', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const now = clock()
  const first = await take(dataDir, root, { now })
  const link = async () => { throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' }) }
  const second = await take(dataDir, root, { now, link })
  assert.equal(second.success, true)
  assert.equal(second.totals.linked, 0)
  assert.equal(second.totals.copied, Object.keys(KEPT).length)
  assert.notEqual(fs.statSync(path.join(root, first.id, 'data/.owner-key')).ino, fs.statSync(path.join(root, second.id, 'data/.owner-key')).ino)
  assert.equal(second.verification.ok, true)
})

// ---- permissions -------------------------------------------------------------

test('snapshot directories are 0700 and files 0600 even with a permissive umask', async (t) => {
  const previous = process.umask(0)
  t.after(() => process.umask(previous))
  const { base, dataDir } = makeDataDir()
  fs.chmodSync(path.join(dataDir, 'chats/c1.json'), 0o666)
  const root = path.join(base, 'snapshots')
  const exportFile = path.join(base, 'export.json')
  fs.writeFileSync(exportFile, '{}', { mode: 0o666 })
  const result = await take(dataDir, root, { neo4j: { status: 'ok', path: exportFile, fileName: 'export.json' } })

  const dir = path.join(root, result.id)
  assert.equal(mode(root), 0o700)
  const walk = (p) => {
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, entry.name)
      if (entry.isDirectory()) {
        assert.equal(mode(full), 0o700, full)
        walk(full)
      } else {
        assert.equal(mode(full), 0o600, full)
      }
    }
  }
  assert.equal(mode(dir), 0o700)
  walk(dir)
})

// ---- atomicity -----------------------------------------------------------------

test('an interrupted snapshot stays .partial, is never listed and is cleaned up', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  let copies = 0
  const copy = async (src, dest) => {
    if (++copies === 3) throw new Error('disk full')
    return snaps.copyWithHash(src, dest)
  }
  await assert.rejects(take(dataDir, root, { copy, now: clock() }), /disk full/)
  assert.deepEqual(await snaps.listSnapshots(root), [])
  assert.deepEqual(fs.readdirSync(root), [], 'the partial directory is removed')

  // A crash (no cleanup) leaves a .partial directory: it is not listed and cannot be verified or restored
  const crashed = path.join(root, '.partial-2026-12-10T01-00-00-000Z')
  fs.mkdirSync(path.join(crashed, 'data'), { recursive: true })
  fs.writeFileSync(path.join(crashed, 'manifest.json'), JSON.stringify({ id: '2026-12-10T01-00-00-000Z', files: [] }))
  assert.deepEqual(await snaps.listSnapshots(root), [])
  await assert.rejects(snaps.verifySnapshot(root, '2026-12-10T01-00-00-000Z'), (err) => err.status === 404)

  // The next snapshot's pruning removes the stale partial
  const result = await take(dataDir, root, { now: clock() })
  await snaps.pruneSnapshots(root, { keepLast: 5, keepDaily: 0, keepWeekly: 0 })
  assert.deepEqual(fs.readdirSync(root), [result.id])
})

// ---- retention ---------------------------------------------------------------

test('retention keeps the last N plus the newest per day and per week', () => {
  const ids = [
    '2026-12-10T12-00-00-000Z', '2026-12-10T02-00-00-000Z', // Thu
    '2026-12-09T02-00-00-000Z', // Wed
    '2026-12-08T02-00-00-000Z', // Tue
    '2026-12-07T02-00-00-000Z', // Mon (new ISO week starts)
    '2026-12-06T02-00-00-000Z', // Sun, previous week
    '2026-12-01T02-00-00-000Z', // Tue, previous week
    '2026-11-25T02-00-00-000Z', // two weeks back
    '2026-11-18T02-00-00-000Z' // three weeks back
  ]
  const { keep, remove } = snaps.planRetention(ids, { keepLast: 1, keepDaily: 3, keepWeekly: 3 })
  assert.deepEqual(keep, [
    '2026-12-10T12-00-00-000Z', // last 1, newest of day 1, newest of week 1
    '2026-12-09T02-00-00-000Z', // day 2
    '2026-12-08T02-00-00-000Z', // day 3
    '2026-12-06T02-00-00-000Z', // week 2
    '2026-11-25T02-00-00-000Z' // week 3
  ])
  assert.deepEqual(remove, ids.filter(id => !keep.includes(id)))
})

test('retention never removes the newest snapshot, even with every keep set to 0', () => {
  const ids = ['2026-12-10T02-00-00-000Z', '2026-12-09T02-00-00-000Z']
  const { keep, remove } = snaps.planRetention(ids, { keepLast: 0, keepDaily: 0, keepWeekly: 0 })
  assert.deepEqual(keep, ['2026-12-10T02-00-00-000Z'])
  assert.deepEqual(remove, ['2026-12-09T02-00-00-000Z'])
})

test('pruning deletes old snapshots but never the newest or a protected one', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const now = clock()
  const ids = []
  for (let i = 0; i < 4; i++) ids.push((await take(dataDir, root, { now })).id)
  const { removed } = await snaps.pruneSnapshots(root, { keepLast: 1, keepDaily: 0, keepWeekly: 0 }, { protect: [ids[0]] })
  assert.deepEqual(removed.sort(), [ids[1], ids[2]])
  assert.deepEqual((await snaps.listSnapshots(root)).map(s => s.id), [ids[3], ids[0]])
})

test('pruning leaves the partial being written alone', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  await take(dataDir, root, { now: clock() })
  const active = '.partial-2026-12-10T05-00-00-000Z'
  fs.mkdirSync(path.join(root, active))
  await snaps.pruneSnapshots(root, { keepLast: 1, keepDaily: 0, keepWeekly: 0 }, { activePartial: active })
  assert.ok(fs.existsSync(path.join(root, active)))
})

// ---- list and delete ---------------------------------------------------------

test('listSnapshots reports size, counts, Neo4j state and verification, newest first', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const now = clock()
  await take(dataDir, root, { now })
  await take(dataDir, root, { now, neo4j: { status: 'skipped', reason: 'Neo4j is not available' } })
  const list = await snaps.listSnapshots(root)
  assert.equal(list.length, 2)
  assert.ok(list[0].id > list[1].id)
  assert.equal(list[0].files, Object.keys(KEPT).length)
  assert.ok(list[0].bytes > 0)
  assert.equal(list[0].linked, Object.keys(KEPT).length)
  assert.equal(list[0].verified, true)
  assert.deepEqual(list[0].neo4j, { status: 'skipped', reason: 'Neo4j is not available' })
})

test('deleteSnapshot removes one snapshot and rejects bad or unknown ids', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  await assert.rejects(snaps.deleteSnapshot(root, '../data'), (err) => err.status === 400)
  await assert.rejects(snaps.deleteSnapshot(root, '2020-01-01T00-00-00-000Z'), (err) => err.status === 404)
  await snaps.deleteSnapshot(root, id)
  assert.deepEqual(await snaps.listSnapshots(root), [])
  assert.ok(fs.existsSync(path.join(dataDir, '.owner-key')))
})

// ---- verify ------------------------------------------------------------------

test('verifySnapshot reports changed, missing and extra files', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const exportFile = path.join(base, 'export.json')
  fs.writeFileSync(exportFile, '{}')
  const { id } = await take(dataDir, root, { neo4j: { status: 'ok', path: exportFile, fileName: 'export.json' } })
  const clean = await snaps.verifySnapshot(root, id)
  assert.deepEqual({ ok: clean.ok, missing: clean.missing, changed: clean.changed, extra: clean.extra }, { ok: true, missing: [], changed: [], extra: [] })
  assert.equal(clean.checked, Object.keys(KEPT).length + 1)

  const dir = path.join(root, id)
  fs.writeFileSync(path.join(dir, 'data/wallets/wallets.json'), '{"wallets":[]}')
  fs.rmSync(path.join(dir, 'data/.secret-key'))
  fs.writeFileSync(path.join(dir, 'data/planted.json'), '{}')
  fs.writeFileSync(path.join(dir, 'neo4j/export.json'), '{"tampered":true}')
  const report = await snaps.verifySnapshot(root, id)
  assert.equal(report.ok, false)
  assert.deepEqual(report.changed.sort(), ['data/wallets/wallets.json', 'neo4j/export.json'])
  assert.deepEqual(report.missing, ['data/.secret-key'])
  assert.deepEqual(report.extra, ['data/planted.json'])
})

test('verifySnapshot rejects path traversal in the id and in manifest entries', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  await assert.rejects(snaps.verifySnapshot(root, `${id}/..`), (err) => err.status === 400)
  const manifestFile = path.join(root, id, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  manifest.files.push({ path: '../../outside.txt', size: 1, mode: '0600', mtimeMs: 0, sha256: 'x' })
  fs.writeFileSync(manifestFile, JSON.stringify(manifest))
  await assert.rejects(snaps.verifySnapshot(root, id), (err) => err.status === 400)
})

// ---- restore -----------------------------------------------------------------

test('planRestore lists what would change without touching data/', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), '{"id":"c1","messages":["newer"]}')
  fs.rmSync(path.join(dataDir, 'wallets/wallets.json'))
  fs.chmodSync(path.join(dataDir, 'secrets.json'), 0o600)
  fs.writeFileSync(path.join(dataDir, 'chats/c2.json'), '{}')
  const before = listFiles(dataDir).map(f => [f, sha256(path.join(dataDir, f))])

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.add, ['wallets/wallets.json'])
  assert.deepEqual(plan.update.sort(), ['chats/c1.json', 'secrets.json'])
  assert.deepEqual(plan.extra, ['chats/c2.json'])
  assert.equal(plan.unchanged, Object.keys(KEPT).length - 3)
  assert.deepEqual(listFiles(dataDir).map(f => [f, sha256(path.join(dataDir, f))]), before)
})

test('applyRestore copies files back with their modes and keeps extra files unless asked', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'newer')
  fs.chmodSync(path.join(dataDir, 'chats/c1.json'), 0o600)
  fs.rmSync(path.join(dataDir, '.owner-key'))
  fs.writeFileSync(path.join(dataDir, 'chats/c2.json'), '{}')

  const plan = await snaps.planRestore({ dataDir, root, id })
  const summary = await snaps.applyRestore({ dataDir, root, id, plan })
  assert.deepEqual({ added: summary.added, updated: summary.updated, deleted: summary.deleted, keptExtra: summary.keptExtra }, { added: 1, updated: 1, deleted: 0, keptExtra: 1 })
  assert.equal(fs.readFileSync(path.join(dataDir, 'chats/c1.json'), 'utf8'), KEPT['chats/c1.json'])
  assert.equal(mode(path.join(dataDir, 'chats/c1.json')), 0o640)
  assert.equal(mode(path.join(dataDir, '.owner-key')), 0o600)
  assert.ok(fs.existsSync(path.join(dataDir, 'chats/c2.json')))
  assert.ok(!listFiles(dataDir).some(f => f.includes('.restore-')), 'no temp files left behind')

  const again = await snaps.applyRestore({ dataDir, root, id, plan: await snaps.planRestore({ dataDir, root, id }), deleteExtra: true })
  assert.equal(again.deleted, 1)
  assert.ok(!fs.existsSync(path.join(dataDir, 'chats/c2.json')))
  assert.ok(fs.existsSync(path.join(dataDir, 'logs/server.log')), 'excluded files are never deleted')
})

test('a restore never rewrites or deletes the append-only audit log', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { 'audit/2026-11.jsonl': '{"action":"old"}\n' })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  const manifest = JSON.parse(fs.readFileSync(path.join(root, id, 'manifest.json'), 'utf8'))
  assert.ok(manifest.files.some(f => f.path === 'audit/2026-11.jsonl'), 'the audit log is still backed up')

  fs.appendFileSync(path.join(dataDir, 'audit/2026-11.jsonl'), '{"action":"newer"}\n')
  writeFiles(dataDir, { 'audit/2026-12.jsonl': '{"action":"restore"}\n' })
  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.update, [])
  assert.deepEqual(plan.extra, [])
  assert.deepEqual(plan.preserved, ['audit/2026-11.jsonl'])
  await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.match(fs.readFileSync(path.join(dataDir, 'audit/2026-11.jsonl'), 'utf8'), /newer/)
  assert.ok(fs.existsSync(path.join(dataDir, 'audit/2026-12.jsonl')))
})

// ---- restore: published records ----------------------------------------------

const RECORD_LOG = 'federation/records/log.jsonl'
const recordObject = (name) => `federation/records/objects/${name}.json`
const logLine = (name) => JSON.stringify({ at: `2026-12-11T00:00:0${name.length}.000Z`, event: 'created', cid: name })
const logOf = (...names) => names.map(logLine).join('\n') + '\n'
const readData = (dataDir, rel) => fs.readFileSync(path.join(dataDir, rel), 'utf8')

test('a restore onto a data dir with no record store brings back the snapshot\'s records and log', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"a"}', [RECORD_LOG]: logOf('a') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.rmSync(path.join(dataDir, 'federation'), { recursive: true })

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.add.sort(), [RECORD_LOG, recordObject('bafkreia')])
  assert.deepEqual(plan.merge, [])
  await snaps.applyRestore({ dataDir, root, id, plan })
  assert.equal(readData(dataDir, recordObject('bafkreia')), '{"record":"a"}')
  assert.equal(readData(dataDir, RECORD_LOG), logOf('a'))
})

test('a record object and log line written after the snapshot survive a restore that deletes extra files', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"a"}', [RECORD_LOG]: logOf('a') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  writeFiles(dataDir, { [recordObject('bafkreib')]: '{"record":"b"}' })
  fs.appendFileSync(path.join(dataDir, RECORD_LOG), logLine('bb'))
  fs.appendFileSync(path.join(dataDir, RECORD_LOG), '\n')
  writeFiles(dataDir, { 'chats/c2.json': '{}' })

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.extra, ['chats/c2.json'], 'records are never listed for deletion')
  assert.deepEqual(plan.update, [])
  assert.deepEqual(plan.merge, [])
  assert.deepEqual(plan.preserved, [RECORD_LOG], 'the longer log is left alone')
  const summary = await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.equal(summary.deleted, 1)
  assert.equal(readData(dataDir, recordObject('bafkreib')), '{"record":"b"}')
  assert.equal(readData(dataDir, RECORD_LOG), logOf('a', 'bb'))

  const handBuilt = { ...plan, add: [], update: [], extra: [recordObject('bafkreib'), RECORD_LOG] }
  const forced = await snaps.applyRestore({ dataDir, root, id, plan: handBuilt, deleteExtra: true })
  assert.equal(forced.deleted, 0, 'a plan built elsewhere cannot delete records either')
  assert.equal(readData(dataDir, recordObject('bafkreib')), '{"record":"b"}')
  assert.equal(readData(dataDir, RECORD_LOG), logOf('a', 'bb'))
})

test('canon documents are append-only like records: kept, never deleted, and their log merged', async () => {
  const CANON_LOG = 'federation/canons/log.jsonl'
  const canonObject = (name) => `federation/canons/objects/${name}.json`
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [canonObject('bafkreia')]: '{"canon":"a"}', [CANON_LOG]: logOf('a', 'bb'), 'federation/canon-subscriptions.json': '{"subscriptions":{}}' })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  writeFiles(dataDir, { [canonObject('bafkreib')]: '{"canon":"b"}', 'federation/canon-subscriptions.json': '{"subscriptions":{"x":1}}' })
  fs.writeFileSync(path.join(dataDir, CANON_LOG), logOf('a', 'ccc'))

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.extra, [], 'canon documents are never listed for deletion')
  assert.deepEqual(plan.merge, [{ path: CANON_LOG, lines: 1 }])
  assert.deepEqual(plan.update, ['federation/canon-subscriptions.json'], 'subscriptions are ordinary state')
  await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.equal(readData(dataDir, canonObject('bafkreib')), '{"canon":"b"}')
  assert.equal(readData(dataDir, CANON_LOG), logOf('a', 'ccc', 'bb'))
  assert.equal(readData(dataDir, 'federation/canon-subscriptions.json'), '{"subscriptions":{}}')
})

test('plugin statements are append-only in a restore like records: kept, never deleted, logs merged', async () => {
  const { base, dataDir } = makeDataDir()
  const LOG = 'federation/plugin-statements/log.jsonl'
  const object = (name) => `federation/plugin-statements/objects/${name}.json`
  writeFiles(dataDir, { [object('bafkreia')]: '{"statement":"a"}', [LOG]: logOf('a') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  // A statement received since the snapshot, and a log that lost the snapshot's line
  writeFiles(dataDir, { [object('bafkreib')]: '{"statement":"b"}', [LOG]: logOf('bb') })

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.extra, [], 'statements are never listed for deletion')
  assert.deepEqual(plan.merge, [{ path: LOG, lines: 1 }])
  await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.equal(readData(dataDir, object('bafkreib')), '{"statement":"b"}')
  assert.equal(readData(dataDir, LOG), logOf('bb', 'a'))
})

test('a record object that differs on disk from the snapshot\'s copy is left as it is', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"a"}', [recordObject('bafkreic')]: '{"record":"c"}' })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.writeFileSync(path.join(dataDir, recordObject('bafkreia')), '{"record":"on disk"}')
  fs.chmodSync(path.join(dataDir, recordObject('bafkreic')), 0o640)

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.update, [])
  assert.deepEqual(plan.preserved.sort(), [recordObject('bafkreia'), recordObject('bafkreic')])
  const summary = await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.equal(summary.updated, 0)
  assert.equal(readData(dataDir, recordObject('bafkreia')), '{"record":"on disk"}')
  assert.equal(mode(path.join(dataDir, recordObject('bafkreic'))), 0o640)
})

test('a restore appends the snapshot\'s log lines the disk lacks, once', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [RECORD_LOG]: logOf('a', 'bb', 'dddd') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.writeFileSync(path.join(dataDir, RECORD_LOG), logOf('a', 'bb', 'ccc'))

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.merge, [{ path: RECORD_LOG, lines: 1 }])
  assert.deepEqual(plan.update, [])
  assert.deepEqual(plan.preserved, [])
  const summary = await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.equal(summary.merged, 1)
  assert.equal(summary.mergedLines, 1)
  assert.deepEqual(summary.errors, [])
  assert.equal(readData(dataDir, RECORD_LOG), logOf('a', 'bb', 'ccc', 'dddd'))

  const again = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(again.merge, [])
  assert.deepEqual(again.preserved, [RECORD_LOG])
  const second = await snaps.applyRestore({ dataDir, root, id, plan: again, deleteExtra: true })
  assert.equal(second.merged, 0)
  assert.equal(second.mergedLines, 0)
  assert.equal(readData(dataDir, RECORD_LOG), logOf('a', 'bb', 'ccc', 'dddd'))
})

test('merged log lines start on a fresh line when the disk log ends in a half line', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [RECORD_LOG]: logOf('a', 'bb', 'dddd', 'eeeee') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.writeFileSync(path.join(dataDir, RECORD_LOG), `${logOf('a', 'bb')}{"at":"2026`)

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.merge, [{ path: RECORD_LOG, lines: 2 }])
  const summary = await snaps.applyRestore({ dataDir, root, id, plan })
  assert.equal(summary.merged, 1)
  assert.equal(summary.mergedLines, 2)
  assert.equal(readData(dataDir, RECORD_LOG), `${logOf('a', 'bb')}{"at":"2026\n${logOf('dddd', 'eeeee')}`)
})

test('a record file written between the plan and the restore is not replaced', async () => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"a"}', [RECORD_LOG]: logOf('a') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.rmSync(path.join(dataDir, 'federation'), { recursive: true })
  const plan = await snaps.planRestore({ dataDir, root, id })
  writeFiles(dataDir, { [RECORD_LOG]: logOf('bb') })

  const summary = await snaps.applyRestore({ dataDir, root, id, plan })
  assert.deepEqual(summary.errors.map(e => e.path), [RECORD_LOG])
  assert.equal(readData(dataDir, RECORD_LOG), logOf('bb'))
  assert.equal(readData(dataDir, recordObject('bafkreia')), '{"record":"a"}')
  assert.ok(!listFiles(dataDir).some(f => f.includes('.restore-')), 'no temp files left behind')
})

test('applyRestore never writes through a symlinked directory out of data/', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  const outside = tempDir('void-outside-')
  fs.rmSync(path.join(dataDir, 'wallets'), { recursive: true })
  fs.symlinkSync(outside, path.join(dataDir, 'wallets'))
  const summary = await snaps.applyRestore({ dataDir, root, id, plan: await snaps.planRestore({ dataDir, root, id }) })
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.deepEqual(summary.errors.map(e => e.path), ['wallets/wallets.json'])
})

// ---- mirror ------------------------------------------------------------------

test('mirror paths must be absolute, existing, writable directories outside the snapshot root and data/', async (t) => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  fs.mkdirSync(root)
  const good = tempDir('void-mirror-')
  const file = path.join(base, 'a-file')
  fs.writeFileSync(file, '')
  const readOnly = tempDir('void-mirror-ro-')
  fs.chmodSync(readOnly, 0o500)
  t.after(() => fs.chmodSync(readOnly, 0o700))

  assert.deepEqual(await snaps.validateMirrorPath(good, { root, dataDir }), { ok: true, path: fs.realpathSync(good) })
  const cases = {
    'relative/mirror': /absolute/,
    [path.join(base, 'missing')]: /does not exist/,
    [file]: /not a directory/,
    [path.join(root, 'inner')]: /snapshot/,
    [root]: /snapshot/,
    [dataDir]: /data/,
    [path.join(dataDir, 'chats')]: /data/,
    [`${good}\0x`]: /absolute/
  }
  fs.mkdirSync(path.join(root, 'inner'))
  for (const [candidate, error] of Object.entries(cases)) {
    const result = await snaps.validateMirrorPath(candidate, { root, dataDir })
    assert.equal(result.ok, false, candidate)
    assert.match(result.error, error, candidate)
  }
  if (process.getuid?.() !== 0) {
    const result = await snaps.validateMirrorPath(readOnly, { root, dataDir })
    assert.equal(result.ok, false)
    assert.match(result.error, /writable/)
  }
})

test('mirrorSnapshot copies a snapshot, hard-links unchanged files within the mirror and applies its own retention', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const mirror = tempDir('void-mirror-')
  const now = clock()
  const retention = { keepLast: 2, keepDaily: 0, keepWeekly: 0 }

  const first = await take(dataDir, root, { now })
  const m1 = await snaps.mirrorSnapshot({ root, id: first.id, mirrorPath: mirror, dataDir, retention })
  assert.equal(m1.ok, true)
  assert.equal(m1.copied, Object.keys(KEPT).length)
  assert.deepEqual(listFiles(path.join(mirror, first.id, 'data')), Object.keys(KEPT).sort())
  assert.equal(mode(path.join(mirror, first.id)), 0o700)
  assert.equal(mode(path.join(mirror, first.id, 'data/.owner-key')), 0o600)

  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'changed')
  const second = await take(dataDir, root, { now })
  const m2 = await snaps.mirrorSnapshot({ root, id: second.id, mirrorPath: mirror, dataDir, retention })
  assert.equal(m2.linked, Object.keys(KEPT).length - 1)
  assert.equal(m2.copied, 1)
  const ino = (id, rel) => fs.statSync(path.join(mirror, id, 'data', rel)).ino
  assert.equal(ino(first.id, 'secrets.json'), ino(second.id, 'secrets.json'))
  assert.notEqual(fs.statSync(path.join(root, second.id, 'data/secrets.json')).ino, ino(second.id, 'secrets.json'), 'mirror links stay inside the mirror')

  const third = await take(dataDir, root, { now })
  const m3 = await snaps.mirrorSnapshot({ root, id: third.id, mirrorPath: mirror, dataDir, retention })
  assert.deepEqual(m3.pruned, [first.id])
  assert.deepEqual(fs.readdirSync(mirror).sort(), [second.id, third.id])
  assert.equal((await snaps.verifySnapshot(mirror, third.id)).ok, true)
})

test('mirrorSnapshot reports an invalid mirror instead of throwing', async () => {
  const { base, dataDir } = makeDataDir()
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  const result = await snaps.mirrorSnapshot({ root, id, mirrorPath: path.join(base, 'unplugged-drive'), dataDir, retention: { keepLast: 1 } })
  assert.equal(result.ok, false)
  assert.match(result.error, /does not exist/)
})

// ---- root resolution ---------------------------------------------------------

test('the snapshot root follows the backup location unless snapshots.path is set', () => {
  assert.equal(snaps.resolveSnapshotRoot({ backupPath: '/srv/void/backups/neo4j' }), '/srv/void/backups/snapshots')
  assert.equal(snaps.resolveSnapshotRoot({ backupPath: '/mnt/exports' }), '/mnt/exports/snapshots')
  assert.equal(snaps.resolveSnapshotRoot({ backupPath: '/mnt/exports', snapshots: { path: '/mnt/snaps' } }), '/mnt/snaps')
})

// A filesystem without hard links (some network and FAT-style volumes) refuses link(); the tests put it in place
// of fs.promises.link
const noLinks = async () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }) }

test('without hard links a record is renamed into place with its mode and mtime', async (t) => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"a"}', [RECORD_LOG]: logOf('a') })
  fs.chmodSync(path.join(dataDir, recordObject('bafkreia')), 0o600)
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  const { mtimeMs } = fs.statSync(path.join(dataDir, recordObject('bafkreia')))
  fs.rmSync(path.join(dataDir, 'federation'), { recursive: true })

  const plan = await snaps.planRestore({ dataDir, root, id })
  t.mock.method(fs.promises, 'link', noLinks)
  const summary = await snaps.applyRestore({ dataDir, root, id, plan })
  assert.deepEqual(summary.errors, [])
  assert.equal(summary.added, 2)
  assert.equal(readData(dataDir, recordObject('bafkreia')), '{"record":"a"}')
  assert.equal(readData(dataDir, RECORD_LOG), logOf('a'))
  assert.equal(mode(path.join(dataDir, recordObject('bafkreia'))), 0o600)
  assert.equal(Math.round(fs.statSync(path.join(dataDir, recordObject('bafkreia'))).mtimeMs / 1000), Math.round(mtimeMs / 1000))
  assert.ok(!listFiles(dataDir).some(f => f.includes('.restore-')), 'no temp files left behind')
})

test('without hard links a record file written between the plan and the restore is still not replaced', async (t) => {
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"a"}' })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.rmSync(path.join(dataDir, 'federation'), { recursive: true })
  const plan = await snaps.planRestore({ dataDir, root, id })
  writeFiles(dataDir, { [recordObject('bafkreia')]: '{"record":"newer"}' })

  t.mock.method(fs.promises, 'link', noLinks)
  const summary = await snaps.applyRestore({ dataDir, root, id, plan })
  assert.deepEqual(summary.errors.map(e => e.path), [recordObject('bafkreia')])
  assert.equal(readData(dataDir, recordObject('bafkreia')), '{"record":"newer"}')
  assert.ok(!listFiles(dataDir).some(f => f.includes('.restore-')), 'no temp files left behind')
})

test('a restore appends the snapshot\'s record burn ledger lines the disk lacks, like the record log', async () => {
  const BURNS = 'federation/records/burns.jsonl'
  const { base, dataDir } = makeDataDir()
  writeFiles(dataDir, { [BURNS]: logOf('a', 'bb') })
  const root = path.join(base, 'snapshots')
  const { id } = await take(dataDir, root)
  fs.writeFileSync(path.join(dataDir, BURNS), logOf('a', 'ccc'))

  const plan = await snaps.planRestore({ dataDir, root, id })
  assert.deepEqual(plan.merge, [{ path: BURNS, lines: 1 }])
  assert.deepEqual(plan.extra, [])
  await snaps.applyRestore({ dataDir, root, id, plan, deleteExtra: true })
  assert.equal(readData(dataDir, BURNS), logOf('a', 'ccc', 'bb'))
})
