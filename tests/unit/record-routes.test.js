// /api/federation/records routes: status, own list and publish. The record service is stubbed on the shared
// instance; the audit entry carries ids only, and service errors reach the client with their status.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { listen } = require('./helpers/http-server')
const { errorHandler } = require('../../server/middleware/error-handler')
const { HttpError } = require('../../server/lib/http-error')
const audit = require('../../server/services/audit-log')
const { getRecordService } = require('../../server/services/federation/records/record-service')
const recordRoutes = require('../../server/routes/federation/records')
const { getRecordImporter } = require('../../server/services/federation/records/record-import')
const { getRecordMirror } = require('../../server/services/federation/records/record-mirror')
const { getRecordBurns } = require('../../server/services/federation/records/record-burns')

const CID = 'bafkreitest'
const SECRET = 'a private thought'

// A well-formed record CID (CID v1, raw, sha2-256, base32)
const CID_V1 = 'bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe'
const OWN_BYTES = Buffer.from('{"kind":"publish","canonical":true}')
const OWN_ENTRY = { cid: CID, kind: 'publish', author: '0xabc', root: null, target: 'mem_1', at: '2026-01-01T00:00:00.000Z' }

// role: the federation role the caller has (null for none)
const start = async (t, publish, role = 'local') => {
  const records = getRecordService()
  const audits = []
  t.mock.method(audit, 'record', (req, action, target, detail) => { audits.push({ action, target, detail }) })
  t.mock.method(records, 'availability', () => ({ available: true, reason: null, author: '0xabc' }))
  // The store's entry carries more than the route may show (origin, and anything added later)
  t.mock.method(records, 'ownHeads', async () => [{ author: '0xabc', head: CID, count: 2 }])
  t.mock.method(records, 'ownBytes', async (cid) => (cid === CID ? OWN_BYTES : null))
  t.mock.method(records, 'listOwn', async () => [{ ...OWN_ENTRY, origin: 'own', extra: SECRET }])
  const result = (extra) => async () => ({ cid: CID, record: { kind: 'x', text: SECRET }, ...extra })
  t.mock.method(records, 'patchMemory', result({ reused: false }))
  t.mock.method(records, 'withdraw', result({ reused: false }))
  t.mock.method(records, 'annotate', result())
  t.mock.method(records, 'keepImported', async (id) => ({ id, keptAt: '2026-02-02T00:00:00.000Z' }))
  const mirror = getRecordMirror()
  const settings = { mode: 'trusted', maxBytes: 1048576, maxPerPeer: 100, fetchTimeoutMs: 5000 }
  const mirroredEntry = { cid: 'bafkm', kind: 'publish', author: 'authorB', root: null, target: null, origin: 'peer:void-a', at: '2026-02-01T00:00:00.000Z' }
  t.mock.method(mirror, 'status', async () => ({ settings, usage: { count: 1, bytes: 10 }, blockedAuthors: ['authorC'], peers: [], pendingApply: 2 }))
  t.mock.method(mirror, 'blockedAuthors', async () => ['authorC'])
  t.mock.method(mirror, 'updateSettings', async (patch) => ({ ...settings, ...patch }))
  t.mock.method(mirror, 'authors', async () => [{ author: 'authorB', count: 1, bytes: 10 }, { author: 'authorC', count: 1, bytes: 5 }])
  t.mock.method(mirror, 'mirrored', async () => [{ ...mirroredEntry, extra: SECRET }])
  t.mock.method(mirror, 'dropRecord', async (cid) => ({ cid, bytes: 10, unpinned: true }))
  t.mock.method(mirror, 'dropAuthor', async () => ({ count: 2, bytes: 20, kept: 1 }))
  t.mock.method(mirror, 'blockAuthor', async () => ['authorC', 'authorD'])
  t.mock.method(mirror, 'unblockAuthor', async () => [])
  const importer = getRecordImporter()
  const importResult = { cid: CID, kind: 'publish', root: 'root1', outcome: 'held', inboxId: 'inb_1', message: SECRET }
  t.mock.method(importer, 'importByCid', async () => importResult)
  t.mock.method(records, 'history', async () => ({ root: CID, status: 'live', versions: [{ cid: CID }], annotations: [], withdrawn: null }))
  // Burn weights: a record named in `burned` has a verified burn that meets its minimum
  const burns = getRecordBurns()
  const burned = new Map()
  const weightOf = (cid) => burned.get(cid) ?? { verified: false, amount: 0, raw: '0', txs: [], pending: [], minimum: null, meetsMinimum: false, network: 'mainnet-beta', endorsements: { amount: 0, raw: '0', wallets: 0, txs: [] } }
  t.mock.method(burns, 'weights', async (cids) => new Map(cids.map((cid) => [cid, weightOf(cid)])))
  t.mock.method(records, 'ownRootMemories', async () => null)
  t.mock.method(records, 'ownRootMemory', async () => null)
  t.mock.method(records, 'republishMemory', result({ reused: false }))
  t.mock.method(records, 'restore', async (root) => ({ id: 'mem_9', root, head: 'bafkhead' }))
  t.mock.method(records, 'patchRecord', result())
  t.mock.method(records, 'publishMemory', publish || (async () => ({ cid: CID, reused: false, record: { kind: 'publish', text: SECRET } })))
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => { if (role) req.federationAuth = { role, isLocal: role === 'local' }; next() })
  app.use('/api/federation', recordRoutes)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  // `headers`: extra request headers (OWNER signs the request as the owner)
  const call = async (method, route, body, headers = {}) => {
    const res = await fetch(`${url}/api/federation${route}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: res.status, body: await res.json() }
  }
  const raw = async (route) => {
    const res = await fetch(`${url}/api/federation${route}`)
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  }
  return { raw, call, audits, records, importer, importResult, mirror, settings, mirroredEntry, burns, burned, weightOf }
}

test('GET /records/status returns the availability', async (t) => {
  const { call } = await start(t)
  const res = await call('GET', '/records/status')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, available: true, reason: null, author: '0xabc' })
})

test('GET /records/own returns the own records with a count', async (t) => {
  const { call } = await start(t)
  const res = await call('GET', '/records/own')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, count: 1, records: [OWN_ENTRY] })
})

test('POST /records/publish/:memoryId returns 201 and audits ids only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 201)
  assert.equal(res.body.success, true)
  assert.equal(res.body.cid, CID)
  assert.equal(res.body.reused, false)
  assert.equal(records.publishMemory.mock.calls[0].arguments[0], 'mem_1')
  assert.deepEqual(audits, [{ action: 'federation.record.publish', target: 'mem_1', detail: { cid: CID, reused: false } }])
  assert.ok(!JSON.stringify(audits).includes(SECRET))
})

test('POST /records/publish/:memoryId answers 200 when it reuses the record already published', async (t) => {
  const { call, audits } = await start(t, async () => ({ cid: CID, reused: true, record: { kind: 'publish' } }))
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 200)
  assert.equal(res.body.reused, true)
  assert.deepEqual(audits, [{ action: 'federation.record.publish', target: 'mem_1', detail: { cid: CID, reused: true } }])
})

test('a service HttpError reaches the client with its status and writes no audit entry', async (t) => {
  const { call, audits } = await start(t, async () => { throw new HttpError(409, 'Memory is not shared') })
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 409)
  assert.equal(res.body.error, 'Memory is not shared')
  assert.equal(audits.length, 0)
})

test('the routes refuse a caller that is not an admin', async (t) => {
  const { call, records } = await start(t, undefined, null)
  for (const [method, route] of [['POST', '/records/publish/mem_1'], ['GET', '/records/history/r'], ['POST', '/records/patch/mem_1'],
    ['POST', '/records/withdraw/r'], ['POST', '/records/annotate/c']]) {
    const res = await call(method, route, method === 'POST' ? { note: 'n' } : undefined)
    assert.equal(res.status, 403, route)
  }
  for (const name of ['publishMemory', 'patchMemory', 'withdraw', 'annotate', 'history']) assert.equal(records[name].mock.calls.length, 0, name)
})

test('the routes refuse a federation peer', async (t) => {
  const { call, records, audits } = await start(t, undefined, 'peer')
  const routes = [['POST', '/records/publish/mem_1'], ['GET', '/records/own'], ['GET', '/records/status'], ['GET', '/records/history/r'],
    ['POST', '/records/patch/mem_1'], ['POST', '/records/withdraw/r'], ['POST', '/records/annotate/c']]
  for (const [method, route] of routes) {
    const res = await call(method, route, method === 'POST' ? { note: 'n' } : undefined)
    assert.equal(res.status, 403, route)
  }
  for (const name of ['publishMemory', 'patchMemory', 'withdraw', 'annotate', 'history']) assert.equal(records[name].mock.calls.length, 0, name)
  assert.equal(audits.length, 0)
})

test('GET /records/history/:root spreads the history into the response', async (t) => {
  const { call, records, audits, weightOf } = await start(t)
  const res = await call('GET', '/records/history/root1')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, root: CID, status: 'live', versions: [{ cid: CID }], annotations: [], withdrawn: null, burns: { [CID]: weightOf(CID) } })
  assert.equal(records.history.mock.calls[0].arguments[0], 'root1')
  assert.equal(audits.length, 0)
})

test('POST /records/patch/:memoryId returns 201 and audits ids and the note length only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/patch/mem_1', { note: SECRET })
  assert.equal(res.status, 201)
  assert.equal(res.body.success, true)
  assert.equal(res.body.cid, CID)
  assert.equal(res.body.reused, false)
  assert.deepEqual(records.patchMemory.mock.calls[0].arguments, ['mem_1', { note: SECRET }])
  assert.deepEqual(audits, [{ action: 'federation.record.patch', target: 'mem_1', detail: { cid: CID, reused: false, noteLength: SECRET.length } }])
  assert.ok(!JSON.stringify(audits).includes(SECRET))
})

test('POST /records/patch/:memoryId answers 200 when it re-points the memory at the patch already published', async (t) => {
  const { call, audits, records } = await start(t)
  records.patchMemory.mock.mockImplementation(async () => ({ cid: CID, reused: true, record: { kind: 'patch' } }))
  const res = await call('POST', '/records/patch/mem_1')
  assert.equal(res.status, 200)
  assert.equal(res.body.reused, true)
  assert.deepEqual(audits, [{ action: 'federation.record.patch', target: 'mem_1', detail: { cid: CID, reused: true, noteLength: 0 } }])
})

test('POST /records/withdraw/:root answers 201, or 200 when reused, and audits ids and the note length only', async (t) => {
  const first = await start(t)
  const res = await first.call('POST', '/records/withdraw/root1', { note: SECRET })
  assert.equal(res.status, 201)
  assert.equal(res.body.reused, false)
  assert.deepEqual(first.records.withdraw.mock.calls[0].arguments, ['root1', { note: SECRET }])
  assert.deepEqual(first.audits, [{ action: 'federation.record.withdraw', target: 'root1', detail: { cid: CID, reused: false, noteLength: SECRET.length } }])
  assert.ok(!JSON.stringify(first.audits).includes(SECRET))
})

test('POST /records/withdraw/:root answers 200 when it reuses the withdrawal', async (t) => {
  const { call, audits } = await start(t)
  getRecordService().withdraw.mock.mockImplementation(async () => ({ cid: CID, reused: true, record: { kind: 'invalidate' } }))
  const res = await call('POST', '/records/withdraw/root1')
  assert.equal(res.status, 200)
  assert.equal(res.body.reused, true)
  assert.deepEqual(audits, [{ action: 'federation.record.withdraw', target: 'root1', detail: { cid: CID, reused: true, noteLength: 0 } }])
})

test('POST /records/annotate/:cid returns 201 and audits the annotated cid with the note length only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/annotate/target1', { note: SECRET })
  assert.equal(res.status, 201)
  assert.equal(res.body.cid, CID)
  assert.deepEqual(records.annotate.mock.calls[0].arguments, ['target1', { note: SECRET }])
  assert.deepEqual(audits, [{ action: 'federation.record.annotate', target: 'target1', detail: { cid: CID, noteLength: SECRET.length } }])
  assert.ok(!JSON.stringify(audits).includes(SECRET))
})

test('patch and withdraw pass an absent, empty or whitespace note to the service as null', async (t) => {
  const { call, records, audits } = await start(t)
  for (const body of [undefined, {}, { note: '' }, { note: '  \n ' }]) {
    await call('POST', '/records/patch/mem_1', body)
    await call('POST', '/records/withdraw/root1', body)
  }
  for (const name of ['patchMemory', 'withdraw']) {
    assert.equal(records[name].mock.calls.length, 4)
    for (const c of records[name].mock.calls) assert.deepEqual(c.arguments[1], { note: null })
  }
  assert.ok(audits.every((a) => a.detail.noteLength === 0))
})

test('annotate passes the note as given, so the service refuses an empty one', async (t) => {
  const { call, records } = await start(t, undefined)
  records.annotate.mock.mockImplementation(async (cid, { note }) => {
    if (!note) throw new HttpError(400, 'note is required')
    return { cid: CID, record: {} }
  })
  const res = await call('POST', '/records/annotate/target1', { note: '' })
  assert.equal(res.status, 400)
  assert.deepEqual(records.annotate.mock.calls[0].arguments, ['target1', { note: '' }])
})

test('a non-string note answers 400 without calling the service', async (t) => {
  const { call, records, audits } = await start(t)
  for (const route of ['/records/patch/mem_1', '/records/withdraw/root1', '/records/annotate/target1']) {
    const res = await call('POST', route, { note: 5 })
    assert.equal(res.status, 400, route)
    assert.equal(res.body.error, 'note must be a string')
  }
  for (const name of ['patchMemory', 'withdraw', 'annotate']) assert.equal(records[name].mock.calls.length, 0, name)
  assert.equal(audits.length, 0)
})

test('a service HttpError keeps its status on patch, withdraw, annotate and history', async (t) => {
  const { call, records, audits } = await start(t)
  for (const name of ['patchMemory', 'withdraw', 'annotate', 'history']) records[name].mock.mockImplementation(async () => { throw new HttpError(404, 'Unknown') })
  for (const [method, route] of [['POST', '/records/patch/m'], ['POST', '/records/withdraw/r'], ['POST', '/records/annotate/c'], ['GET', '/records/history/r']]) {
    const res = await call(method, route, method === 'POST' ? { note: 'n' } : undefined)
    assert.equal(res.status, 404, route)
  }
  assert.equal(audits.length, 0)
})

// A fresh process that loads only the routes (as server start does), so the hook cannot come from this file's own requires
test('requiring the routes leaves the record approval hook registered', () => {
  const script = "require('./server/routes/federation/records'); process.stdout.write(typeof require('./server/services/memory-inbox').approvalHooks.record)"
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', script], { cwd: require('node:path').join(__dirname, '..', '..'), encoding: 'utf8' })
  assert.equal(out, 'function')
})

test('POST /records/import/:cid answers 201 for held and edit-held and audits kind, root and outcome only', async (t) => {
  const { call, audits, importer, importResult } = await start(t)
  for (const outcome of ['held', 'edit-held']) {
    audits.length = 0
    importer.importByCid.mock.mockImplementation(async () => ({ ...importResult, outcome }))
    const res = await call('POST', '/records/import/' + CID)
    assert.equal(res.status, 201, outcome)
    assert.deepEqual(res.body, { success: true, ...importResult, outcome })
    assert.deepEqual(audits, [{ action: 'federation.record.import', target: CID, detail: { kind: 'publish', root: 'root1', outcome } }])
    assert.ok(!JSON.stringify(audits).includes(SECRET))
  }
  assert.equal(importer.importByCid.mock.calls[0].arguments[0], CID)
})

test('POST /records/import/:cid answers 200 for withdrawn and stored', async (t) => {
  const { call, importer, importResult } = await start(t)
  for (const outcome of ['withdrawn', 'stored']) {
    importer.importByCid.mock.mockImplementation(async () => ({ ...importResult, outcome }))
    assert.equal((await call('POST', '/records/import/' + CID)).status, 200, outcome)
  }
})

test('POST /records/import/:cid passes a service HttpError through with no audit entry', async (t) => {
  const { call, audits, importer } = await start(t)
  importer.importByCid.mock.mockImplementation(async () => { throw new HttpError(422, 'Record failed verification') })
  const res = await call('POST', '/records/import/' + CID)
  assert.equal(res.status, 422)
  assert.equal(res.body.error, 'Record failed verification')
  assert.equal(audits.length, 0)
})

test('POST /records/keep/:memoryId returns the kept time and audits the id only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/keep/mem_1')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, id: 'mem_1', keptAt: '2026-02-02T00:00:00.000Z' })
  assert.equal(records.keepImported.mock.calls[0].arguments[0], 'mem_1')
  assert.deepEqual(audits, [{ action: 'federation.record.keep', target: 'mem_1', detail: {} }])
})

test('POST /records/keep/:memoryId passes a service HttpError through', async (t) => {
  const { call, audits, records } = await start(t)
  records.keepImported.mock.mockImplementation(async () => { throw new HttpError(409, 'Only an imported memory whose record was withdrawn can be kept') })
  const res = await call('POST', '/records/keep/mem_1')
  assert.equal(res.status, 409)
  assert.equal(audits.length, 0)
})

test('import and keep refuse a caller that is not an admin', async (t) => {
  for (const role of [null, 'peer']) {
    const { call, records, importer, audits } = await start(t, undefined, role)
    assert.equal((await call('POST', '/records/import/' + CID)).status, 403)
    assert.equal((await call('POST', '/records/keep/mem_1')).status, 403)
    assert.equal(importer.importByCid.mock.calls.length, 0)
    assert.equal(records.keepImported.mock.calls.length, 0)
    assert.equal(audits.length, 0)
  }
})

test('GET /records/head answers an admin with the own heads and audits nothing', async (t) => {
  const { call, audits } = await start(t)
  const res = await call('GET', '/records/head')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, heads: [{ author: '0xabc', head: CID, count: 2 }] })
  assert.equal(audits.length, 0)
})

test('GET /records/head answers a peer that passes the trust gate and refuses one that does not', async (t) => {
  const trusted = await start(t, undefined, 'peer')
  // The trust gate lets a local caller through; a bare peer carries no signed proof
  const refused = await trusted.call('GET', '/records/head')
  assert.ok([400, 401, 403].includes(refused.status), String(refused.status))
  assert.equal(trusted.records.ownHeads.mock.calls.length, 0)
  const passes = await start(t, undefined, 'peer')
  passes.records.ownHeads.mock.mockImplementation(async () => [])
  const app = express()
  app.use((req, res, next) => { req.federationAuth = { role: 'peer', isLocal: true }; next() })
  app.use('/api/federation', recordRoutes)
  const { url } = await listen(app, t)
  const res = await fetch(`${url}/api/federation/records/head`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { success: true, heads: [] })
})

test('GET /records/:cid returns exactly the stored bytes of an own record', async (t) => {
  const { raw, records } = await start(t)
  records.ownBytes.mock.mockImplementation(async (cid) => (cid === CID_V1 ? OWN_BYTES : null))
  const ok = await raw(`/records/${CID_V1}`)
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.bytes, OWN_BYTES)
  assert.match(ok.headers.get('content-type'), /^application\/json/)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.equal(records.ownBytes.mock.calls[0].arguments[0], CID_V1)
})

test('GET /records/:cid answers 404 for a record that is not own and for non-CIDs', async (t) => {
  const { raw, call, records } = await start(t)
  records.ownBytes.mock.mockImplementation(async () => null)
  const missing = await call('GET', `/records/${CID_V1}`)
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { success: false, error: 'Record not found' })
  const before = records.ownBytes.mock.calls.length
  for (const token of ['nothing', 'status2']) assert.equal((await raw(`/records/${token}`)).status, 404, token)
  assert.equal(records.ownBytes.mock.calls.length, before)
})

test('GET /records/status and /records/own still answer as before', async (t) => {
  const { call } = await start(t)
  assert.equal((await call('GET', '/records/status')).body.available, true)
  assert.equal((await call('GET', '/records/own')).body.count, 1)
})

test('GET /records/mirror answers the status with the own count and latest and the authors with their blocked flag', async (t) => {
  const { call, audits, settings, records } = await start(t)
  records.listOwn.mock.mockImplementation(async () => [{ ...OWN_ENTRY, at: '2026-01-01T00:00:00.000Z' }, { ...OWN_ENTRY, cid: 'x', at: '2026-03-01T00:00:00.000Z' }])
  const res = await call('GET', '/records/mirror')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, {
    success: true,
    settings,
    usage: { count: 1, bytes: 10 },
    blockedAuthors: ['authorC'],
    peers: [],
    pendingApply: 2,
    own: { count: 2, latest: '2026-03-01T00:00:00.000Z' },
    authors: [{ author: 'authorB', count: 1, bytes: 10, blocked: false, burned: 0 }, { author: 'authorC', count: 1, bytes: 5, blocked: true, burned: 0 }]
  })
  assert.equal(audits.length, 0)
})

test('GET /records/mirror reports no latest when nothing was published', async (t) => {
  const { call, records } = await start(t)
  records.listOwn.mock.mockImplementation(async () => [])
  const res = await call('GET', '/records/mirror')
  assert.deepEqual(res.body.own, { count: 0, latest: null })
})

test('GET /records/mirror and /records/mirrored are owner routes that /records/:cid does not swallow', async (t) => {
  const { call } = await start(t, undefined, 'peer')
  assert.equal((await call('GET', '/records/mirror')).status, 403)
  assert.equal((await call('GET', '/records/mirrored')).status, 403)
  const admin = await start(t)
  assert.equal((await admin.call('GET', '/records/mirror')).body.success, true)
  const listed = await admin.call('GET', '/records/mirrored')
  assert.equal(listed.status, 200)
  assert.equal(listed.body.success, true)
})

test('PUT /records/mirror/settings returns the new settings and audits them', async (t) => {
  const { call, audits, mirror } = await start(t)
  const res = await call('PUT', '/records/mirror/settings', { mode: 'verified', maxPerPeer: 7 })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.settings, { mode: 'verified', maxBytes: 1048576, maxPerPeer: 7, fetchTimeoutMs: 5000 })
  assert.deepEqual(mirror.updateSettings.mock.calls[0].arguments, [{ mode: 'verified', maxPerPeer: 7 }])
  assert.deepEqual(audits, [{ action: 'federation.record.mirror.settings', target: 'mirror', detail: res.body.settings }])
})

test('PUT /records/mirror/settings answers a service 400 and audits nothing', async (t) => {
  const { call, audits, mirror } = await start(t)
  mirror.updateSettings.mock.mockImplementation(async () => { throw new HttpError(400, 'maxBytes must be an integer from 1 to 2') })
  const res = await call('PUT', '/records/mirror/settings', { maxBytes: 1.5 })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /maxBytes/)
  assert.equal(audits.length, 0)
})

test('GET /records/mirrored lists the mirrored records, optionally by author, without extra fields', async (t) => {
  const { call, mirror, mirroredEntry } = await start(t)
  const res = await call('GET', '/records/mirrored?author=authorB')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, count: 1, records: [{ ...mirroredEntry, burn: { amount: 0, meetsMinimum: false, endorsements: { amount: 0, wallets: 0 } } }] })
  assert.deepEqual(mirror.mirrored.mock.calls[0].arguments, [{ author: 'authorB', limit: Infinity }])
  await call('GET', '/records/mirrored')
  assert.deepEqual(mirror.mirrored.mock.calls[1].arguments, [{ author: undefined, limit: Infinity }])
})

test('POST /records/drop/:cid answers the drop and audits bytes and unpinned', async (t) => {
  const { call, audits, mirror } = await start(t)
  const res = await call('POST', '/records/drop/bafkm')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, cid: 'bafkm', bytes: 10, unpinned: true })
  assert.deepEqual(mirror.dropRecord.mock.calls[0].arguments, ['bafkm'])
  assert.deepEqual(audits, [{ action: 'federation.record.drop', target: 'bafkm', detail: { bytes: 10, unpinned: true } }])
})

test('POST /records/drop/:cid answers 404 for a record not held and 409 for one that is not mirrored', async (t) => {
  const { call, audits, mirror } = await start(t)
  mirror.dropRecord.mock.mockImplementation(async () => { throw new HttpError(404, 'Record not found') })
  assert.equal((await call('POST', '/records/drop/nope')).status, 404)
  mirror.dropRecord.mock.mockImplementation(async () => { throw new HttpError(409, 'Only a mirrored record can be dropped') })
  const res = await call('POST', '/records/drop/own1')
  assert.equal(res.status, 409)
  assert.equal(res.body.error, 'Only a mirrored record can be dropped')
  assert.equal(audits.length, 0)
})

test('POST /records/drop-author/:author answers the totals and audits them', async (t) => {
  const { call, audits, mirror } = await start(t)
  const res = await call('POST', '/records/drop-author/authorB')
  assert.deepEqual(res.body, { success: true, count: 2, bytes: 20, kept: 1 })
  assert.deepEqual(mirror.dropAuthor.mock.calls[0].arguments, ['authorB'])
  assert.deepEqual(audits, [{ action: 'federation.record.drop-author', target: 'authorB', detail: { count: 2, bytes: 20, kept: 1 } }])
  mirror.dropAuthor.mock.mockImplementation(async () => { throw new HttpError(400, 'bad author') })
  assert.equal((await call('POST', '/records/drop-author/x')).status, 400)
  assert.equal(audits.length, 1)
})

test('POST and DELETE /records/block/:author block and unblock and audit the author', async (t) => {
  const { call, audits, mirror } = await start(t)
  const blocked = await call('POST', '/records/block/authorD')
  assert.deepEqual(blocked.body, { success: true, blockedAuthors: ['authorC', 'authorD'] })
  assert.deepEqual(mirror.blockAuthor.mock.calls[0].arguments, ['authorD'])
  const unblocked = await call('DELETE', '/records/block/authorD')
  assert.deepEqual(unblocked.body, { success: true, blockedAuthors: [] })
  assert.deepEqual(mirror.unblockAuthor.mock.calls[0].arguments, ['authorD'])
  assert.deepEqual(audits, [
    { action: 'federation.record.block', target: 'authorD', detail: {} },
    { action: 'federation.record.unblock', target: 'authorD', detail: {} }
  ])
  mirror.blockAuthor.mock.mockImplementation(async () => { throw new HttpError(409, 'Too many blocked authors') })
  assert.equal((await call('POST', '/records/block/authorE')).status, 409)
  assert.equal(audits.length, 2)
})

test('the mirror owner routes refuse a federation peer and touch nothing', async (t) => {
  const { call, mirror, audits } = await start(t, undefined, 'peer')
  const routes = [['PUT', '/records/mirror/settings'], ['POST', '/records/drop/c'], ['POST', '/records/drop-author/a'], ['POST', '/records/block/a'], ['DELETE', '/records/block/a']]
  for (const [method, route] of routes) assert.equal((await call(method, route, method === 'PUT' ? { mode: 'off' } : undefined)).status, 403, route)
  for (const name of ['updateSettings', 'dropRecord', 'dropAuthor', 'blockAuthor', 'unblockAuthor']) assert.equal(mirror[name].mock.calls.length, 0, name)
  assert.equal(audits.length, 0)
})

test('GET /records/own adds the memory id to each publish record when the graph can say', async (t) => {
  const { call, records } = await start(t)
  const patchEntry = { ...OWN_ENTRY, cid: 'bafkpatch', kind: 'patch', root: CID }
  records.listOwn.mock.mockImplementation(async () => [{ ...OWN_ENTRY, origin: 'own' }, { ...patchEntry, origin: 'own' }])
  records.ownRootMemories.mock.mockImplementation(async () => new Map())
  let res = await call('GET', '/records/own')
  assert.deepEqual(res.body.records, [{ ...OWN_ENTRY, memoryId: null }, patchEntry])
  assert.deepEqual(records.ownRootMemories.mock.calls.at(-1).arguments, [[CID]])
  records.ownRootMemories.mock.mockImplementation(async () => new Map([[CID, 'mem_1']]))
  res = await call('GET', '/records/own')
  assert.equal(res.body.records[0].memoryId, 'mem_1')
})

test('GET /records/history/:root adds the memory id of an own root, null when none points at it', async (t) => {
  const { call, records } = await start(t)
  records.ownRootMemory.mock.mockImplementation(async () => ({ memoryId: null }))
  let res = await call('GET', '/records/history/root1')
  assert.equal(res.body.memoryId, null)
  assert.deepEqual(records.ownRootMemory.mock.calls.at(-1).arguments, [CID])
  records.ownRootMemory.mock.mockImplementation(async () => ({ memoryId: undefined }))
  res = await call('GET', '/records/history/root1')
  assert.equal('memoryId' in res.body, false)
})

test('POST /records/republish/:memoryId returns 201 and audits ids only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/republish/mem_1')
  assert.equal(res.status, 201)
  assert.equal(res.body.cid, CID)
  assert.deepEqual(records.republishMemory.mock.calls[0].arguments, ['mem_1'])
  assert.deepEqual(audits, [{ action: 'federation.record.republish', target: 'mem_1', detail: { cid: CID, reused: false } }])
  records.republishMemory.mock.mockImplementation(async () => ({ cid: CID, record: {}, reused: true }))
  assert.equal((await call('POST', '/records/republish/mem_1')).status, 200)
})

test('POST /records/restore/:root returns 201 with the new memory and audits ids only', async (t) => {
  const { call, audits } = await start(t)
  const res = await call('POST', '/records/restore/root1')
  assert.equal(res.status, 201)
  assert.deepEqual(res.body, { success: true, id: 'mem_9', root: 'root1', head: 'bafkhead' })
  assert.deepEqual(audits, [{ action: 'federation.record.restore', target: 'root1', detail: { memoryId: 'mem_9', head: 'bafkhead' } }])
})

test('POST /records/patch-record/:root passes the fields and note, returns 201 and audits the note length only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/patch-record/root1', { memory: { text: SECRET }, note: '  ' })
  assert.equal(res.status, 201)
  assert.deepEqual(records.patchRecord.mock.calls[0].arguments, ['root1', { fields: { text: SECRET }, note: null }])
  assert.deepEqual(audits, [{ action: 'federation.record.patch-record', target: 'root1', detail: { cid: CID, noteLength: 0 } }])
  assert.equal(JSON.stringify(audits).includes(SECRET), false)
  records.patchRecord.mock.mockImplementation(async () => { throw new HttpError(409, 'A memory points at this record') })
  assert.equal((await call('POST', '/records/patch-record/root1', { memory: {} })).status, 409)
  assert.equal(audits.length, 1)
})

// Record burns (ADR 0027). The burn service is stubbed; the routes pass the body through and audit what was burned.
const BURN_CID = 'bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e'
const BURN_TX = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW'
const BURN_MINT = 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump'
const BURNER = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB'
const confirm = { amount: '1000', mint: BURN_MINT, wallet: BURNER, network: 'mainnet-beta' }

// Spending routes take the owner (ADR 0027): the owner's root credential stands in for the owner key here
const OWNER_TOKEN = 'record-routes-owner-token'
const OWNER = { authorization: `Bearer ${OWNER_TOKEN}` }
const asOwner = (t) => {
  const before = process.env.ADMIN_TOKEN
  process.env.ADMIN_TOKEN = OWNER_TOKEN
  t.after(() => { if (before === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = before })
}

const stubBurns = (t, burns) => {
  asOwner(t)
  t.mock.method(burns, 'overview', async ({ withAddresses = false } = {}) => ({ settings: { burning: false }, rpc: { network: 'mainnet-beta', matches: true }, wallet: { available: true, reason: null, ...(withAddresses && { addresses: [{ publicKey: confirm.wallet, label: 'Main' }] }) } }))
  t.mock.method(burns, 'updateSettings', async (patch) => ({ burning: false, ...patch }))
  t.mock.method(burns, 'discover', async () => ({ found: 1, scanned: 3 }))
  t.mock.method(burns, 'recordBurns', async (cid) => ({ cid, kind: 'publish', author: confirm.wallet, weight: { verified: false }, proofs: [] }))
  t.mock.method(burns, 'quote', async (cid, { amount }) => ({ id: 'q1', cid, ...confirm, amount: amount ?? '1000' }))
  t.mock.method(burns, 'burn', async () => ({ tx: BURN_TX, state: 'pending', sent: 'confirmed', explorerUrl: `https://solscan.io/tx/${BURN_TX}`, amount: '1000' }))
  t.mock.method(burns, 'addProof', async (cid, tx) => ({ tx, state: 'verified' }))
}

test('the burn settings routes answer the overview and audit a change', async (t) => {
  const { call, audits, burns } = await start(t)
  stubBurns(t, burns)
  const read = await call('GET', '/records/burns/settings')
  assert.equal(read.status, 200)
  assert.equal(read.body.rpc.network, 'mainnet-beta')
  const res = await call('PUT', '/records/burns/settings', { burning: true }, OWNER)
  assert.deepEqual(res.body, { success: true, settings: { burning: true } })
  assert.deepEqual(audits, [{ action: 'federation.record.burns.settings', target: 'record-burns', detail: { burning: true } }])
})

test('POST /records/burns/:cid/quote passes the amount and audits nothing; the burn is audited with what was burned', async (t) => {
  const { call, audits, burns } = await start(t)
  stubBurns(t, burns)
  const quote = await call('POST', `/records/burns/${BURN_CID}/quote`, { amount: '1500' }, OWNER)
  assert.equal(quote.status, 200)
  assert.equal(quote.body.quote.amount, '1500')
  assert.deepEqual(burns.quote.mock.calls[0].arguments, [BURN_CID, { amount: '1500', backer: undefined }])
  assert.equal(audits.length, 0)

  const res = await call('POST', `/records/burns/${BURN_CID}/burn`, { quoteId: 'q1', confirm }, OWNER)
  assert.equal(res.status, 201)
  assert.equal(res.body.tx, BURN_TX)
  assert.deepEqual(burns.burn.mock.calls[0].arguments, [BURN_CID, { quoteId: 'q1', confirm }])
  assert.deepEqual(audits, [{
    action: 'federation.record.burn',
    target: BURN_CID,
    detail: { tx: BURN_TX, amount: '1000', sent: 'confirmed', state: 'pending', mint: confirm.mint, wallet: confirm.wallet, network: confirm.network }
  }])
})

test('a refused burn keeps its status and writes no audit entry', async (t) => {
  const { call, audits, burns } = await start(t)
  stubBurns(t, burns)
  burns.burn.mock.mockImplementation(async () => { throw new HttpError(400, 'The confirmation does not match the quote') })
  const res = await call('POST', `/records/burns/${BURN_CID}/burn`, { quoteId: 'q1' }, OWNER)
  assert.equal(res.status, 400)
  assert.equal(audits.length, 0)
})

test('burn proofs, a record\'s burns and a chain scan pass through; proofs are audited', async (t) => {
  const { call, audits, burns } = await start(t)
  stubBurns(t, burns)
  const proof = await call('POST', `/records/burns/${BURN_CID}/proofs`, { tx: BURN_TX })
  assert.equal(proof.status, 201)
  assert.deepEqual(proof.body.proof, { tx: BURN_TX, state: 'verified' })
  assert.deepEqual(audits, [{ action: 'federation.record.burn-proof', target: BURN_CID, detail: { tx: BURN_TX, state: 'verified' } }])
  const read = await call('GET', `/records/burns/${BURN_CID}`)
  assert.equal(read.body.cid, BURN_CID)
  const scan = await call('POST', `/records/burns/scan/${confirm.wallet}`)
  assert.deepEqual(scan.body, { success: true, author: confirm.wallet, found: 1, scanned: 3 })
})

test('spending takes the owner: a local caller or the federation admin token cannot turn burning on, quote or burn', async (t) => {
  for (const role of ['local', 'admin']) {
    const { call, burns } = await start(t, undefined, role)
    stubBurns(t, burns)
    for (const [method, route, body] of [['PUT', '/records/burns/settings', { burning: true }], ['POST', `/records/burns/${BURN_CID}/quote`, {}], ['POST', `/records/burns/${BURN_CID}/burn`, { quoteId: 'q1', confirm }]]) {
      assert.equal((await call(method, route, body)).status, 401, `${role} ${method} ${route}`)
      assert.equal((await call(method, route, body, { authorization: 'Bearer not-the-owner' })).status, 401, `${role} ${method} ${route}`)
    }
    // Reading and verifying stay with the federation admin
    assert.equal((await call('GET', '/records/burns/settings')).status, 200)
    assert.equal((await call('POST', `/records/burns/${BURN_CID}/proofs`, { tx: BURN_TX })).status, 201)
    assert.equal(burns.updateSettings.mock.callCount() + burns.quote.mock.callCount() + burns.burn.mock.callCount(), 0)
  }
})

test('a peer reaches none of the burn routes', async (t) => {
  const { call, burns } = await start(t, undefined, 'peer')
  stubBurns(t, burns)
  for (const [method, route, body] of [['GET', '/records/burns/settings'], ['PUT', '/records/burns/settings', {}], ['POST', `/records/burns/${BURN_CID}/quote`, {}], ['POST', `/records/burns/${BURN_CID}/burn`, { quoteId: 'q1', confirm }], ['POST', `/records/burns/${BURN_CID}/proofs`, { tx: BURN_TX }], ['GET', `/records/burns/${BURN_CID}`], ['POST', `/records/burns/scan/${confirm.wallet}`]]) {
    // 403 from the federation role gate, 401 from the owner gate of the spending routes
    assert.ok([401, 403].includes((await call(method, route, body)).status), `${method} ${route}`)
  }
  assert.equal(burns.burn.mock.callCount(), 0)
})

test('GET /records/mirrored ranks burned records first, then by amount, then by endorsements, then newest', async (t) => {
  const { call, mirror, burned, weightOf } = await start(t)
  const entry = (cid, at) => ({ cid, kind: 'publish', author: 'authorB', root: null, target: null, origin: 'peer:void-a', at })
  mirror.mirrored.mock.mockImplementation(async () => [entry('new', '2026-03-01T00:00:00.000Z'), entry('small', '2026-02-01T00:00:00.000Z'), entry('big', '2026-01-01T00:00:00.000Z'), entry('under', '2026-02-15T00:00:00.000Z'), entry('backed', '2026-01-15T00:00:00.000Z'), entry('backed-under', '2026-01-10T00:00:00.000Z')])
  const backing = (amount, wallets) => ({ amount, raw: String(amount * 1e6), wallets, txs: [] })
  burned.set('small', { ...weightOf('x'), verified: true, amount: 1000, meetsMinimum: true })
  // A large backing never lifts a record over a larger author burn, nor makes it meet its minimum
  burned.set('big', { ...weightOf('x'), verified: true, amount: 5000, meetsMinimum: true })
  burned.set('backed', { ...weightOf('x'), endorsements: backing(90000, 3) })
  burned.set('under', { ...weightOf('x'), verified: true, amount: 10, meetsMinimum: false })
  burned.set('backed-under', { ...weightOf('x'), verified: true, amount: 10, meetsMinimum: false, endorsements: backing(100, 1) })
  const res = await call('GET', '/records/mirrored')
  assert.deepEqual(res.body.records.map((r) => [r.cid, r.burn.amount, r.burn.endorsements.amount]), [['big', 5000, 0], ['small', 1000, 0], ['backed-under', 10, 100], ['under', 10, 0], ['backed', 0, 90000], ['new', 0, 0]])
  assert.deepEqual(res.body.records.find((r) => r.cid === 'backed').burn, { amount: 0, meetsMinimum: false, endorsements: { amount: 90000, wallets: 3 } })
  // Authors are ordered by what they burned themselves; backing by others does not count toward it
  const authors = await call('GET', '/records/mirror')
  assert.equal(authors.body.authors.find((a) => a.author === 'authorB').burned, 6020)
})

test('POST /records/burns/:cid/quote passes a backer; a backing burn is audited as one', async (t) => {
  const { call, audits, burns } = await start(t)
  stubBurns(t, burns)
  burns.burn.mock.mockImplementation(async () => ({ tx: BURN_TX, state: 'pending', sent: 'confirmed', explorerUrl: null, amount: '100', backing: true }))
  await call('POST', `/records/burns/${BURN_CID}/quote`, { backer: confirm.wallet }, OWNER)
  assert.deepEqual(burns.quote.mock.calls[0].arguments, [BURN_CID, { amount: undefined, backer: confirm.wallet }])
  await call('POST', `/records/burns/${BURN_CID}/burn`, { quoteId: 'q1', confirm }, OWNER)
  assert.equal(audits[0].detail.backing, true)
})

test('GET /records/burns/settings shows the wallet addresses to the owner only, not to the federation admin token', async (t) => {
  for (const role of ['admin', 'local']) {
    const { call, burns } = await start(t, undefined, role)
    stubBurns(t, burns)
    const admin = await call('GET', '/records/burns/settings')
    assert.equal(admin.status, 200)
    assert.equal(admin.body.wallet.addresses, undefined, role)
    assert.deepEqual(burns.overview.mock.calls[0].arguments, [{ withAddresses: false }])
    const owner = await call('GET', '/records/burns/settings', undefined, OWNER)
    assert.deepEqual(owner.body.wallet.addresses, [{ publicKey: confirm.wallet, label: 'Main' }])
    assert.deepEqual(burns.overview.mock.calls[1].arguments, [{ withAddresses: true }])
  }
})
