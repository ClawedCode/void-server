// Remote pins of held records on Pinata, by CID: the v3 API first, the legacy pinByHash when the key is refused on
// v3, an unsupported answer when both refuse it (never a re-upload), and jobs followed with backoff until pinned or
// failed, saved across a restart. Pinata is a stub HTTP server on loopback: nothing here calls the real Pinata API.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-remote-pin-'))
process.env.VOID_DATA_DIR = dataDir

const express = require('express')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { listen } = require('./helpers/http-server')
const { errorHandler } = require('../../server/middleware/error-handler')
const audit = require('../../server/services/audit-log')
const { buildRecord, cidOf } = require('../../server/services/federation/records/record-format')
const { createRecordStore, getRecordStore } = require('../../server/services/federation/records/record-store')
const { createPinataPinByCid, stateOf } = require('../../server/services/federation/records/pinata-pin-by-cid')
const { createRemotePins, getRemotePins, BACKOFF_MS, UNSUPPORTED, NOT_CONFIGURED } = require('../../server/services/federation/records/record-remote-pin')
const recordRoutes = require('../../server/routes/federation/records')
const ipfsService = require('../../server/services/ipfs-service')

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 9))
const record = buildRecord({
  kind: 'publish',
  author: bs58.encode(publicKey),
  createdAt: '2026-12-12T00:00:00.000Z',
  prev: null,
  root: null,
  target: null,
  memory: { text: 'Pattern outlasts the heat.', context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-12T00:00:00.000Z' },
  note: null
}, (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)))
const CID = record.cid
const NOT_HELD = cidOf(Buffer.from('a block this server does not hold'))
const JWT = 'stub-jwt'

// A stub of Pinata's API. `plan` decides its answers: which APIs accept a pin by CID, the queue status of each CID
// and which CIDs are pinned. Every request is noted with its path, query, body and Authorization header.
const startPinata = async (t, plan = {}) => {
  const state = { v3: 'accept', legacy: 'accept', queue: new Map(), pinned: new Set(), submitStatus: 'prechecking', fail: null, ...plan }
  const calls = []
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => {
    calls.push({ method: req.method, path: req.path, query: { ...req.query }, body: req.body, auth: req.get('authorization') })
    if (state.fail) return res.status(state.fail).json({ error: 'stub failure' })
    next()
  })
  const refuse = (res, how) => res.status(how).json({ error: { reason: 'NO_SCOPES_FOUND', details: 'refused by the stub' } })
  app.post('/v3/files/public/pin_by_cid', (req, res) => {
    if (state.v3 !== 'accept') return refuse(res, state.v3)
    state.queue.set(req.body.cid, state.submitStatus)
    res.json({ data: { id: 'v3-job-1', cid: req.body.cid, name: req.body.name, status: state.submitStatus, keyvalues: req.body.keyvalues, date_queued: 'now' } })
  })
  app.post('/pinning/pinByHash', (req, res) => {
    if (state.legacy !== 'accept') return refuse(res, state.legacy)
    state.queue.set(req.body.hashToPin, state.submitStatus)
    res.json({ id: 'legacy-job-1', ipfsHash: req.body.hashToPin, status: state.submitStatus, name: req.body.pinataMetadata?.name })
  })
  app.get('/v3/files/public/pin_by_cid', (req, res) => {
    const status = state.queue.get(req.query.cid)
    res.json({ data: { jobs: status ? [{ id: 'v3-job-1', cid: req.query.cid, status }] : [], next_page_token: '' } })
  })
  app.get('/v3/files/public', (req, res) => {
    res.json({ data: { files: state.pinned.has(req.query.cid) ? [{ id: 'f1', cid: req.query.cid }] : [], next_page_token: '' } })
  })
  app.get('/pinning/pinJobs', (req, res) => {
    const status = state.queue.get(req.query.ipfs_pin_hash)
    res.json({ count: status ? 1 : 0, rows: status ? [{ id: 'legacy-job-1', ipfs_pin_hash: req.query.ipfs_pin_hash, status }] : [] })
  })
  app.get('/data/pinList', (req, res) => {
    res.json({ count: 0, rows: state.pinned.has(req.query.cid) && req.query.status === 'pinned' ? [{ ipfs_pin_hash: req.query.cid }] : [] })
  })
  // The job leaves the queue once pinned, as Pinata's does
  const pin = (cid) => { state.queue.delete(cid); state.pinned.add(cid) }
  const { url } = await listen(app, t)
  return { url, state, calls, pin }
}

let fileCounter = 0
// A service against the stub, with a clock the test moves. `config` is the Pinata settings; `reach` the node's
// reachability answer.
const setup = async (t, { plan, config = { enabled: true, jwt: JWT }, reach, file, store } = {}) => {
  const pinata = await startPinata(t, plan)
  const recordStore = store ?? createRecordStore({ dir: fs.mkdtempSync(path.join(dataDir, 'store-')) })
  if (!store) await recordStore.add({ cid: CID, bytes: record.bytes, origin: 'own' })
  const clock = { t: new Date('2026-12-13T00:00:00.000Z') }
  const settings = { ...config }
  const notes = []
  t.mock.method(console, 'log', () => {})
  const jobsFile = file ?? path.join(dataDir, `remote-pins-${fileCounter++}.json`)
  const make = () => createRemotePins({
    store: recordStore,
    pinataConfig: async () => settings,
    client: createPinataPinByCid({ jwt: async () => settings.jwt, baseUrl: pinata.url }),
    reachability: async () => reach ?? { status: 'relay', message: 'not reachable', hostNodes: [] },
    notify: async (n) => { notes.push(n) },
    file: jobsFile,
    now: () => clock.t
  })
  const advance = (ms) => { clock.t = new Date(clock.t.getTime() + ms) }
  return { service: make(), make, pinata, clock, advance, notes, settings, file: jobsFile, store: recordStore }
}

test('a held record is pinned by its CID on the v3 API, nothing uploaded', async (t) => {
  const { service, pinata } = await setup(t)
  const { job, reused } = await service.pin(CID)
  assert.equal(reused, false)
  assert.equal(job.api, 'v3')
  assert.equal(job.state, 'queued')
  assert.equal(job.remoteStatus, 'prechecking')
  assert.equal(job.source, 'own')
  assert.equal(job.reachability.status, 'relay')
  const [submit] = pinata.calls
  assert.equal(submit.path, '/v3/files/public/pin_by_cid')
  assert.equal(submit.auth, `Bearer ${JWT}`)
  assert.equal(submit.body.cid, CID)
  assert.equal(submit.body.host_nodes, undefined, 'no host nodes while the node is not publicly reachable')
  assert.equal(pinata.calls.filter((c) => c.path.includes('pinFileToIPFS')).length, 0)
  const status = await service.status()
  assert.deepEqual(status.capability.supported, true)
  assert.equal(status.capability.api, 'v3')
  assert.equal(status.jobs.length, 1)
})

test('a publicly reachable node is given to Pinata as a host node', async (t) => {
  const hostNodes = ['/ip4/203.0.113.5/tcp/4001/p2p/12D3KooWstub']
  const { service, pinata } = await setup(t, { reach: { status: 'public', message: 'reachable', hostNodes } })
  await service.pin(CID)
  assert.deepEqual(pinata.calls[0].body.host_nodes, hostNodes)
})

test('a key refused on v3 falls back to the legacy pinByHash, and later pins go straight to it', async (t) => {
  const { service, pinata } = await setup(t, { plan: { v3: 403 } })
  const { job } = await service.pin(CID)
  assert.equal(job.api, 'legacy')
  assert.deepEqual(pinata.calls.map((c) => c.path), ['/v3/files/public/pin_by_cid', '/pinning/pinByHash'])
  assert.equal(pinata.calls[1].body.hashToPin, CID)
  assert.equal((await service.status()).capability.api, 'legacy')

  // The legacy job is followed on the legacy endpoints
  pinata.pin(CID)
  const checked = await service.checkNow(CID)
  assert.equal(checked.state, 'pinned')
  assert.ok(pinata.calls.some((c) => c.path === '/data/pinList' && c.query.cid === CID && c.query.status === 'pinned'))
})

test('a plan or key that supports neither API is told plainly, and nothing is re-uploaded', async (t) => {
  const { service, pinata, settings } = await setup(t, { plan: { v3: 403, legacy: 403 } })
  await assert.rejects(service.pin(CID), (err) => err.status === 409 && err.message === UNSUPPORTED)
  assert.deepEqual(pinata.calls.map((c) => c.path), ['/v3/files/public/pin_by_cid', '/pinning/pinByHash'])
  const status = await service.status()
  assert.equal(status.capability.supported, false)
  assert.equal(status.capability.reason, UNSUPPORTED)
  assert.equal(status.jobs.length, 0)

  // Another key has not been asked yet
  settings.jwt = 'another-jwt'
  assert.equal((await service.status()).capability.supported, null)
  // Trying again asks Pinata again (the plan may have changed)
  pinata.state.v3 = 'accept'
  assert.equal((await service.pin(CID)).job.api, 'v3')
})

test('only a held record CID is pinned, and only with Pinata set up', async (t) => {
  const { service, pinata, settings } = await setup(t)
  await assert.rejects(service.pin('QmNotARecord'), (err) => err.status === 400)
  await assert.rejects(service.pin(NOT_HELD), (err) => err.status === 404)
  settings.enabled = false
  await assert.rejects(service.pin(CID), (err) => err.status === 409 && err.message === NOT_CONFIGURED)
  assert.equal((await service.status()).reason, NOT_CONFIGURED)
  assert.equal(pinata.calls.length, 0)
})

test('any other Pinata answer is a failed request, not an unsupported plan', async (t) => {
  const { service } = await setup(t, { plan: { fail: 500 } })
  await assert.rejects(service.pin(CID), (err) => err.status === 502 && /500/.test(err.message))
  assert.equal((await service.status()).capability.supported, null)
})

test('a second ask while the pin is active reuses the job', async (t) => {
  const { service, pinata } = await setup(t)
  await service.pin(CID)
  const again = await service.pin(CID)
  assert.equal(again.reused, true)
  assert.equal(pinata.calls.filter((c) => c.method === 'POST').length, 1)
})

test('two asks at once send one request to Pinata', async (t) => {
  const { service, pinata } = await setup(t)
  const [a, b] = await Promise.all([service.pin(CID), service.pin(CID)])
  assert.deepEqual([a.reused, b.reused], [false, true])
  assert.equal(pinata.calls.filter((c) => c.method === 'POST').length, 1)
})

test('an active job is checked with growing backoff until Pinata holds it, then the owner is told', async (t) => {
  const { service, pinata, advance, notes } = await setup(t)
  await service.pin(CID)

  // Not due yet: nothing is asked
  assert.deepEqual(await service.runDue(), { checked: 0 })
  pinata.state.queue.set(CID, 'searching')
  advance(BACKOFF_MS[0])
  assert.deepEqual(await service.runDue(), { checked: 1 })
  let [job] = (await service.status()).jobs
  assert.equal(job.state, 'searching')
  assert.equal(job.checks, 1)
  const first = Date.parse(job.nextCheckAt) - Date.parse(job.checkedAt)
  assert.equal(first, BACKOFF_MS[1])

  advance(BACKOFF_MS[1])
  await service.runDue()
  ;[job] = (await service.status()).jobs
  assert.equal(Date.parse(job.nextCheckAt) - Date.parse(job.checkedAt), BACKOFF_MS[2])
  assert.equal(notes.length, 0)

  pinata.pin(CID)
  advance(BACKOFF_MS[2])
  await service.runDue()
  ;[job] = (await service.status()).jobs
  assert.equal(job.state, 'pinned')
  assert.equal(job.nextCheckAt, null)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, 'Record pinned on Pinata')
  assert.equal(notes[0].link, '/federation?tab=records')

  // A pinned job is not checked again
  advance(BACKOFF_MS.at(-1))
  assert.deepEqual(await service.runDue(), { checked: 0 })
})

test('a job Pinata gives up on fails with its reason, and can be asked again', async (t) => {
  const { service, pinata, advance, notes } = await setup(t)
  await service.pin(CID)
  pinata.state.queue.set(CID, 'expired')
  advance(BACKOFF_MS[0])
  await service.runDue()
  const [job] = (await service.status()).jobs
  assert.equal(job.state, 'failed')
  assert.match(job.error, /could not find the record/)
  assert.equal(notes[0].title, 'Remote pin of a record failed')

  pinata.state.queue.delete(CID)
  const retry = await service.pin(CID)
  assert.equal(retry.reused, false)
  assert.equal(retry.job.attempts, 2)
  assert.equal(retry.job.state, 'queued')
})

test('a job still not pinned after a day is failed here', async (t) => {
  const { service, pinata, advance } = await setup(t)
  await service.pin(CID)
  pinata.state.queue.set(CID, 'searching')
  advance(27 * 60 * 60 * 1000)
  await service.runDue()
  const [job] = (await service.status()).jobs
  assert.equal(job.state, 'failed')
  assert.match(job.error, /within a day/)
})

test('a check that cannot reach Pinata keeps the job and tries again later', async (t) => {
  const { service, pinata, advance } = await setup(t)
  await service.pin(CID)
  pinata.state.fail = 503
  advance(BACKOFF_MS[0])
  await service.runDue()
  const [job] = (await service.status()).jobs
  assert.equal(job.state, 'queued')
  assert.match(job.lastCheckError, /503/)
  assert.ok(job.nextCheckAt)
})

test('jobs are saved: after a restart the checks go on where they were', async (t) => {
  const { service, make, pinata, advance } = await setup(t)
  await service.pin(CID)
  const restarted = make()
  assert.equal((await restarted.status()).jobs[0].state, 'queued')
  pinata.pin(CID)
  advance(BACKOFF_MS[0])
  assert.deepEqual(await restarted.runDue(), { checked: 1 })
  assert.equal((await restarted.status()).jobs[0].state, 'pinned')
})

test('without Pinata set up the due checks ask nothing', async (t) => {
  const { service, pinata, settings, advance } = await setup(t)
  await service.pin(CID)
  settings.jwt = ''
  advance(BACKOFF_MS[0])
  const before = pinata.calls.length
  assert.deepEqual(await service.runDue(), { checked: 0 })
  assert.equal(pinata.calls.length, before)
  await assert.rejects(service.checkNow(CID), (err) => err.status === 409)
})

test('checkNow answers 404 for a record no pin was asked for', async (t) => {
  const { service } = await setup(t)
  await assert.rejects(service.checkNow(CID), (err) => err.status === 404)
})

test('Pinata queue statuses map to the job states', () => {
  assert.equal(stateOf('prechecking').state, 'queued')
  assert.equal(stateOf('backfilled').state, 'queued')
  assert.equal(stateOf('searching').state, 'searching')
  assert.equal(stateOf('retrieving').state, 'searching')
  for (const failed of ['expired', 'over_free_limit', 'over_max_size', 'invalid_object', 'bad_host_node']) {
    assert.equal(stateOf(failed).state, 'failed', failed)
    assert.ok(stateOf(failed).error, failed)
  }
  assert.equal(stateOf('something_new').state, 'searching')
})

test('the re-upload path to Pinata refuses a held record in any spelling', async (t) => {
  await getRecordStore().add({ cid: CID, bytes: record.bytes, origin: 'own' })
  const upper = `B${CID.slice(1).toUpperCase()}`
  for (const cid of [CID, upper]) {
    await assert.rejects(ipfsService.pinByHashToPinata(cid), (err) => err.status === 409 && /another CID/.test(err.message), cid)
  }
})

test('the remote pin routes: status, pin (202, then 200 when reused) and check, audited without secrets', async (t) => {
  const { service } = await setup(t)
  t.mock.method(console, 'error', () => {})
  // The shared instance answers with the stub-backed service
  const shared = getRemotePins()
  for (const name of ['status', 'pin', 'checkNow']) t.mock.method(shared, name, service[name])
  const audits = []
  t.mock.method(audit, 'record', (req, action, target, detail) => { audits.push({ action, target, detail }) })
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => { req.federationAuth = { role: 'local', isLocal: true }; next() })
  app.use('/api/federation', recordRoutes)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  const call = async (method, route) => {
    const res = await fetch(`${url}/api/federation${route}`, { method })
    return { status: res.status, body: await res.json() }
  }

  const first = await call('POST', `/records/remote-pins/${CID}`)
  assert.equal(first.status, 202)
  assert.equal(first.body.job.state, 'queued')
  const second = await call('POST', `/records/remote-pins/${CID}`)
  assert.equal(second.status, 200)
  assert.equal(second.body.reused, true)
  const status = await call('GET', '/records/remote-pins')
  assert.equal(status.status, 200)
  assert.equal(status.body.configured, true)
  assert.equal(status.body.jobs.length, 1)
  const checked = await call('POST', `/records/remote-pins/${CID}/check`)
  assert.equal(checked.status, 200)
  assert.equal(checked.body.job.checks, 1)
  const missing = await call('POST', `/records/remote-pins/${NOT_HELD}`)
  assert.equal(missing.status, 404)
  assert.deepEqual(audits.map((a) => a.action), ['federation.record.remote-pin', 'federation.record.remote-pin'])
  assert.ok(!JSON.stringify({ audits, status: status.body }).includes(JWT))
})
