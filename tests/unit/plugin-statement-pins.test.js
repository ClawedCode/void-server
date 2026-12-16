// Pins of the owner's own plugin statements (ADR 0033): added to the IPFS node under their own CID when saved, tried
// again when that fails (saving never waits on it), pinned on Pinata by CID when it is set up, never another
// server's statement, and never unpinned (a retracted statement stays pinned). The IPFS node and Pinata are fakes:
// nothing here reaches a real IPFS node, Pinata or any remote pin service.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-statement-pins-'))
process.env.VOID_DATA_DIR = dataDir

const { buildStatement } = require('../../server/services/plugin-manager/statements/statement-format')
const { createStatementStore, getStatementStore, OWN } = require('../../server/services/plugin-manager/statements/statement-store')
const { createPluginDirectory } = require('../../server/services/plugin-manager/statements/plugin-directory')
const { createStatementPins, ownStatementLookup, within, STATEMENT_REMOTE_SUBJECT, STATEMENT_PIN_SOURCE, STATEMENT_UNPIN_REFUSAL, STATEMENT_REUPLOAD_REFUSAL } = require('../../server/services/plugin-manager/statements/statement-pins')
const { createRemotePins, KEY_REJECTED } = require('../../server/services/federation/records/record-remote-pin')
const { cidDigest } = require('../../server/services/federation/records/record-format')

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const keyOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { author: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const me = keyOf(7)
const peerAuthor = keyOf(8)
const SUBJECT = { name: 'void-plugin-loom', repository: 'https://github.com/example/void-plugin-loom' }

let clock = Date.parse('2026-12-16T00:00:00.000Z')
const tick = () => new Date(clock += 1000)
const reviewBy = (key, rating, text = 'Held up.') => buildStatement({ kind: 'review', author: key.author, createdAt: tick().toISOString(), subject: SUBJECT, version: '1.0.0', rating, text }, key.sign)

const quiet = (t) => t.mock.method(console, 'log', () => {})

// A fake IPFS node: what was added, what was removed, and a pin registry. `mode` makes it refuse ('down'), answer
// another CID ('other') or never answer ('hang')
const fakeIpfs = () => {
  const node = { added: [], removed: [], registry: [], mode: 'ok' }
  node.addBlock = async (bytes, cid) => {
    if (node.mode === 'down') throw new Error('connect ECONNREFUSED')
    if (node.mode === 'hang') return new Promise(() => {})
    node.added.push(cid)
    return node.mode === 'other' ? 'bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : cid
  }
  node.removeBlock = async (cid) => { node.removed.push(cid) }
  node.listPins = async () => node.registry
  node.notePin = async (cid, size) => { node.registry.push({ cid, size, type: 'plugin-statement', source: STATEMENT_PIN_SOURCE }) }
  return node
}

// A fake Pinata pin-by-CID client: accepts or refuses every submit, and answers checks from `pinned`
// `accept`: true, or the HTTP status both APIs refuse with (403: the plan, 401: the JWT)
const fakePinata = (accept = true) => {
  const pinata = { submits: [], pinned: new Set() }
  pinata.submit = async (cid, options) => {
    pinata.submits.push({ cid, name: options.name, keyvalues: options.keyvalues })
    const status = accept === true ? null : accept || 403
    return status === null ? { accepted: true, api: 'v3', remoteId: 'job-1', remoteStatus: 'prechecking' } : { accepted: false, refusals: [{ api: 'v3', status }, { api: 'legacy', status }] }
  }
  pinata.check = async (cid) => (pinata.pinned.has(cid) ? { state: 'pinned', remoteStatus: 'pinned', error: null } : { state: null, remoteStatus: null, error: null })
  return pinata
}

const setup = (t, { pinata = null, configured = true, ipfsOn = true, autoRemote = false, storeOverrides = {} } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statement-pins-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = Object.assign(createStatementStore({ dir: path.join(dir, 'statements'), now: tick }), storeOverrides)
  const settingsFile = path.join(dir, 'pin-settings.json')
  if (autoRemote) fs.writeFileSync(settingsFile, JSON.stringify({ autoRemote: true }))
  const holds = (a) => a === me.author
  const ipfs = fakeIpfs()
  const notifications = []
  const pinataState = { configured }
  const enabled = { ipfs: ipfsOn, wallet: true, federation: true }
  const features = { isEnabled: (id) => enabled[id] }
  const remote = pinata && createRemotePins({
    subject: STATEMENT_REMOTE_SUBJECT,
    lookup: ownStatementLookup(store, holds),
    client: pinata,
    pinataConfig: async () => (pinataState.configured ? { enabled: true, jwt: 'stub-jwt' } : {}),
    reachability: async () => ({ status: 'local', message: 'not reachable', hostNodes: [] }),
    notify: async (n) => { notifications.push(n) },
    file: path.join(dir, 'remote-pins.json'),
    now: tick
  })
  const logs = []
  const pins = createStatementPins({ store, wallet: { holds }, ipfs, remote, features, settingsFile, log: (line) => logs.push(line) })
  const directory = createPluginDirectory({
    store,
    wallet: { author: () => me.author, holds, sign: (author, m) => me.sign(m) },
    features,
    peers: { all: () => [] },
    fetchPeer: async () => ({ ok: false, status: 0 }),
    inspectArchive: async () => assert.fail('no archive expected'),
    installFromListing: async () => assert.fail('no install expected'),
    stateFile: path.join(dir, 'state.json'),
    bindingFile: path.join(dir, 'binding.json'),
    pins,
    pinWaitMs: 200,
    now: tick
  })
  return { store, ipfs, pins, directory, remote, logs, notifications, enabled, pinataState }
}

const review = (directory, rating = 4) => directory.publishReview({ ...SUBJECT, version: '1.0.0', rating, text: 'Used it daily.' })

test('a statement the owner signs is pinned on the IPFS node under its own CID', async (t) => {
  const { directory, ipfs } = setup(t)
  const saved = await review(directory)
  assert.deepEqual(saved.pin, { local: 'pinned', remote: null, error: null })
  assert.deepEqual(ipfs.added, [saved.cid])
  assert.deepEqual(ipfs.registry.map((p) => p.cid), [saved.cid])
  const view = await directory.view()
  assert.equal(view.own[0].pinned, true)
  assert.deepEqual(view.pins, { available: true, ipfs: true, remote: null, autoRemote: false })
})

test('a pin that fails never blocks saving, and the scheduled run pins it later', async (t) => {
  const { directory, ipfs, pins, store, logs } = setup(t)
  ipfs.mode = 'down'
  const saved = await review(directory)
  assert.equal(saved.pin.local, 'failed')
  assert.match(saved.pin.error, /ECONNREFUSED/)
  assert.ok(await store.get(saved.cid), 'the statement is saved')
  assert.ok(logs.some((l) => l.includes('not pinned on IPFS yet')))
  assert.equal((await directory.view()).own[0].pinned, false)

  // Still down: the run stops at the first failure
  const down = await pins.pinMissing()
  assert.equal(down.pinned, 0)
  assert.equal(down.failed.cid, saved.cid)

  ipfs.mode = 'ok'
  const later = await pins.pinMissing()
  assert.equal(later.pinned, 1)
  assert.deepEqual(ipfs.added, [saved.cid])
  // Pinned statements are not added again
  assert.equal((await pins.pinMissing()).pinned, 0)
  assert.equal((await directory.view()).own[0].pinned, true)
})

test('saving waits only a moment for a node that does not answer', async (t) => {
  const { directory, ipfs, store } = setup(t)
  ipfs.mode = 'hang'
  const started = Date.now()
  const saved = await review(directory)
  assert.ok(Date.now() - started < 2000)
  assert.equal(saved.pin.local, 'pending')
  assert.ok(await store.get(saved.cid))
})

test('a node that answers another CID is not taken as the pin, and that block is removed again', async (t) => {
  const { directory, ipfs } = setup(t)
  ipfs.mode = 'other'
  const saved = await review(directory)
  assert.equal(saved.pin.local, 'failed')
  assert.match(saved.pin.error, /different CID/)
  assert.deepEqual(ipfs.removed, ['bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'])
  assert.deepEqual(ipfs.registry, [])
})

test('with the IPFS feature off nothing is pinned and saving still works', async (t) => {
  const { directory, ipfs, pins } = setup(t, { ipfsOn: false })
  const saved = await review(directory)
  assert.deepEqual(saved.pin, { local: 'off', remote: null, error: null })
  assert.deepEqual(ipfs.added, [])
  assert.equal((await pins.pinMissing()).skipped, 'The IPFS feature is off')
  await assert.rejects(directory.pinNow(), (err) => err.status === 409)
})

test('statements other servers signed are never pinned, locally or on Pinata', async (t) => {
  const pinata = fakePinata()
  const { store, ipfs, pins, remote } = setup(t, { pinata })
  const theirs = reviewBy(peerAuthor, 2)
  await store.put(theirs.bytes, 'peer:server-b')
  assert.deepEqual(await pins.pinSaved(theirs.cid), { local: 'not-own', remote: null, error: null })
  assert.equal((await pins.pinMissing()).pinned, 0)
  assert.deepEqual(ipfs.added, [])
  await assert.rejects(remote.pin(theirs.cid), (err) => err.status === 404 && err.message === STATEMENT_REMOTE_SUBJECT.notHeld)
  assert.deepEqual(pinata.submits, [])
  assert.equal(await pins.isOwnCid(theirs.cid), false)

  // One signed by the owner's wallet counts as own, whichever server it came from
  const mine = reviewBy(me, 5)
  await store.put(mine.bytes, 'peer:server-b')
  assert.equal((await pins.pinMissing()).pinned, 1)
  assert.deepEqual(ipfs.added, [mine.cid])
})

test('a retracted or replaced statement stays pinned: own statements are never unpinned', async (t) => {
  const { directory, ipfs, pins } = setup(t)
  const first = await review(directory, 3)
  const second = await review(directory, 5)
  const retraction = await directory.retract(second.cid, {})
  assert.equal(retraction.pin.local, 'pinned')
  assert.deepEqual(ipfs.added, [first.cid, second.cid, retraction.cid])
  assert.deepEqual(ipfs.removed, [])
  for (const cid of [first.cid, second.cid, retraction.cid]) assert.equal(await pins.isOwnCid(cid), true)
  // Every spelling of the block is the same statement
  assert.equal(await pins.isOwnCid(`B${first.cid.slice(1).toUpperCase()}`), true)
  assert.equal(await pins.isOwnCid('not-a-cid'), false)
  assert.equal((await directory.view()).own.every((s) => s.pinned), true)
})

test('after a restore every own statement is added to the node again', async (t) => {
  const { directory, ipfs, pins } = setup(t)
  const saved = await review(directory)
  pins.afterRestore()
  await pins.pinMissing() // queued behind the restore's run
  assert.deepEqual(ipfs.added, [saved.cid, saved.cid])
})

test('with automatic remote pins on, a pinned statement is pinned on Pinata by its CID and followed like a record', async (t) => {
  const pinata = fakePinata()
  const { directory, remote, notifications } = setup(t, { pinata, autoRemote: true })
  const saved = await review(directory)
  assert.deepEqual(saved.pin, { local: 'pinned', remote: 'queued', error: null })
  assert.deepEqual(pinata.submits, [{ cid: saved.cid, name: `void-plugin-statement-${saved.cid}`, keyvalues: { source: 'void-server', kind: 'review' } }])

  const view = await directory.view()
  assert.equal(view.pins.remote.configured, true)
  assert.equal(view.pins.remote.jobs[0].cid, saved.cid)
  assert.equal(view.pins.remote.jobs[0].source, 'own')

  // Asking again reuses the job; checking follows it until Pinata holds it
  assert.equal((await directory.remotePin(saved.cid)).reused, true)
  pinata.pinned.add(saved.cid)
  const job = await directory.checkRemotePin(saved.cid)
  assert.equal(job.state, 'pinned')
  assert.equal(notifications[0].title, 'Plugin statement pinned on Pinata')
  assert.equal(notifications[0].link, '/plugins')
  assert.equal(pinata.submits.length, 1)
  assert.equal((await remote.status()).jobs.length, 1)
})

test('Pinata set up later: with automatic remote pins on, the scheduled run asks for statements already pinned', async (t) => {
  const pinata = fakePinata()
  const { directory, pins, pinataState } = setup(t, { pinata, configured: false, autoRemote: true })
  const saved = await review(directory)
  assert.deepEqual(saved.pin, { local: 'pinned', remote: null, error: null })
  assert.deepEqual(pinata.submits, [])
  assert.equal((await directory.view()).pins.remote.configured, false)

  pinataState.configured = true
  const run = await pins.pinMissing()
  assert.deepEqual(run, { pinned: 0, failed: null, remote: 1, skipped: null })
  assert.deepEqual(pinata.submits.map((s) => s.cid), [saved.cid])
  // A statement with a job is not asked for again
  assert.equal((await pins.pinMissing()).remote, 0)
  assert.equal(pinata.submits.length, 1)
})

test('a key Pinata refuses is not asked again on every save; the owner can try again', async (t) => {
  const pinata = fakePinata(403)
  const { directory, pins, logs } = setup(t, { pinata, autoRemote: true })
  const first = await review(directory)
  assert.equal(first.pin.local, 'pinned')
  assert.equal(first.pin.remote, null)
  assert.ok(logs.some((l) => l.includes('not pinned on Pinata')))
  assert.equal(pinata.submits.length, 1)
  await review(directory, 2)
  await pins.pinMissing()
  assert.equal(pinata.submits.length, 1, 'a known refusal is not asked again automatically')
  await assert.rejects(directory.remotePin(first.cid), (err) => err.status === 409 && err.message === STATEMENT_REMOTE_SUBJECT.unsupported)
  assert.equal(pinata.submits.length, 2)
})

test('Pinata set up sends nothing by itself: remote pins are the owner\'s click until automatic pins are turned on', async (t) => {
  const pinata = fakePinata()
  const { directory, pins } = setup(t, { pinata })
  const saved = await review(directory)
  assert.deepEqual(saved.pin, { local: 'pinned', remote: null, error: null })
  assert.equal((await pins.pinMissing()).remote, 0)
  assert.deepEqual(pinata.submits, [], 'no Pinata request after enabling Pinata alone')
  const view = await directory.view()
  assert.equal(view.pins.autoRemote, false)
  assert.equal(view.pins.remote.configured, true)

  // The owner's click per statement, as with records
  const asked = await directory.remotePin(saved.cid)
  assert.equal(asked.reused, false)
  assert.deepEqual(pinata.submits.map((s) => s.cid), [saved.cid])

  // Turned on: the next statement and the scheduled run ask on their own
  assert.deepEqual(await directory.pinSettings({ autoRemote: true }), { autoRemote: true })
  const next = await review(directory, 2)
  assert.equal(next.pin.remote, 'queued')
  assert.deepEqual(pinata.submits.map((s) => s.cid), [saved.cid, next.cid])
  await assert.rejects(directory.pinSettings({}), (err) => err.status === 400)
})

test('a JWT Pinata rejects (401) is kept as this key\'s answer, so automatic pins stop until Try again', async (t) => {
  const pinata = fakePinata(401)
  const { directory, pins, remote } = setup(t, { pinata, autoRemote: true })
  const first = await review(directory)
  assert.equal(first.pin.remote, null)
  assert.equal(pinata.submits.length, 1)
  const { capability } = await remote.status()
  assert.equal(capability.supported, false)
  assert.equal(capability.reason, KEY_REJECTED)
  await review(directory, 2)
  await pins.pinMissing()
  assert.equal(pinata.submits.length, 1, 'a rejected key is not asked again automatically')
  await assert.rejects(directory.remotePin(first.cid), (err) => err.status === 409 && err.message === KEY_REJECTED)
  assert.equal(pinata.submits.length, 2)
})

test('a store that throws while pinning answers a failed pin: saving still succeeds, nothing rejects', async (t) => {
  const { directory, store, pins } = setup(t, { storeOverrides: { get: async () => { throw new Error('disk gone') } } })
  const saved = await review(directory)
  assert.deepEqual(saved.pin, { local: 'failed', remote: null, error: 'disk gone' })
  assert.ok((await store.list()).some((e) => e.cid === saved.cid))
  // The queue goes on after it
  assert.equal((await pins.pinMissing()).pinned, 1)
  assert.equal(await within(Promise.reject(new Error('x')), 1000, 'fallback'), 'fallback')
})

test('only the exact bytes a statement\'s CID names are added to the node', async (t) => {
  const { directory, ipfs } = setup(t, { storeOverrides: { bytesOf: async () => Buffer.from('not the statement') } })
  const saved = await review(directory)
  assert.equal(saved.pin.local, 'failed')
  assert.match(saved.pin.error, /does not match its CID/)
  assert.deepEqual(ipfs.added, [])
})

test('your statements use the pinning rule: one signed here by a since-removed wallet still shows', async (t) => {
  const { directory, store } = setup(t)
  const former = keyOf(11)
  const old = reviewBy(former, 3)
  await store.put(old.bytes, OWN)
  const view = await directory.view()
  assert.deepEqual(view.own.map((s) => s.cid), [old.cid])
})

test('within answers the fallback when the work takes longer, and the work carries on', async () => {
  let finish
  const work = new Promise((resolve) => { finish = resolve })
  assert.equal(await within(work, 10, 'later'), 'later')
  finish('done')
  assert.equal(await within(Promise.resolve('now'), 1000, 'later'), 'now')
})

// --- The IPFS unpin and re-upload paths refuse an own statement --------------------------------------------------

test('the IPFS unpin and re-upload paths refuse an own statement in any spelling, before any request', async (t) => {
  quiet(t)
  const requested = []
  const server = http.createServer((req, res) => {
    requested.push(req.url)
    req.resume()
    req.on('end', () => res.end(JSON.stringify({ Pins: [] })))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  process.env.IPFS_API_URL = `http://127.0.0.1:${server.address().port}`
  const ipfsService = require('../../server/services/ipfs-service')

  const mine = reviewBy(me, 4)
  await getStatementStore().put(mine.bytes, OWN)
  const upper = `B${mine.cid.slice(1).toUpperCase()}`
  for (const token of [mine.cid, upper]) {
    await assert.rejects(ipfsService.unpin(token), (err) => err.status === 409 && err.message === STATEMENT_UNPIN_REFUSAL, token)
    await assert.rejects(ipfsService.unpinFromPinata(token), (err) => err.status === 409 && err.message === STATEMENT_UNPIN_REFUSAL, token)
    await assert.rejects(ipfsService.pinByHashToPinata(token), (err) => err.status === 409 && err.message === STATEMENT_REUPLOAD_REFUSAL, token)
  }
  assert.equal(cidDigest(upper), cidDigest(mine.cid))
  assert.deepEqual(requested, [])

  // Another server's statement held here is not the owner's: the guard lets it through
  const theirs = reviewBy(peerAuthor, 1)
  await getStatementStore().put(theirs.bytes, 'peer:server-b')
  assert.deepEqual(await ipfsService.unpin(theirs.cid), { success: true, cid: theirs.cid })
  assert.deepEqual(requested, [`/api/v0/pin/rm?arg=${theirs.cid}`])
})

// --- Routes ------------------------------------------------------------------------------------------------------

test('the owner routes pin now, ask Pinata and check a statement, and answer what the save pinned', async (t) => {
  quiet(t)
  const express = require('express')
  const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
  const { ownerGate } = require('../../server/middleware/owner-gate')
  const { errorHandler } = require('../../server/middleware/error-handler')
  const { createPluginRoutes } = require('../../server/routes/plugins')
  loadOrCreateKey(fs.mkdtempSync(path.join(dataDir, 'owner-')))

  const pinata = fakePinata()
  const { directory, ipfs, pinataState, pins } = setup(t, { pinata, configured: false })
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/plugins', createPluginRoutes({ pluginManager: {}, versionService: {}, scheduler: null, getDirectory: () => directory }))
  app.use(errorHandler)
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  const call = async (route, body = {}, owner = true, method = 'POST') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/plugins${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) },
      body: JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }

  ipfs.mode = 'down'
  const saved = await call('/directory/reviews', { ...SUBJECT, version: '1.0.0', rating: 4, text: 'Used it daily.' })
  assert.equal(saved.status, 201)
  assert.equal(saved.body.pin.local, 'failed')

  ipfs.mode = 'ok'
  assert.equal((await call('/directory/pins', {}, false)).status, 401)
  const pinned = await call('/directory/pins')
  assert.equal(pinned.status, 200)
  assert.equal(pinned.body.pinned, 1)

  assert.equal((await call(`/directory/remote-pins/${saved.body.cid}`)).status, 409)
  pinataState.configured = true
  const asked = await call(`/directory/remote-pins/${saved.body.cid}`)
  assert.equal(asked.status, 202)
  assert.equal(asked.body.job.state, 'queued')
  assert.equal((await call(`/directory/remote-pins/${saved.body.cid}`)).status, 200)
  const checked = await call(`/directory/remote-pins/${saved.body.cid}/check`)
  assert.equal(checked.status, 200)
  assert.equal(checked.body.job.cid, saved.body.cid)
  assert.equal((await call('/directory/remote-pins/not-a-cid')).status, 400)

  assert.equal((await call('/directory/pins/settings', { autoRemote: true }, false, 'PUT')).status, 401)
  assert.equal((await call('/directory/pins/settings', { autoRemote: 'yes' }, true, 'PUT')).status, 400)
  const turnedOn = await call('/directory/pins/settings', { autoRemote: true }, true, 'PUT')
  assert.equal(turnedOn.status, 200)
  assert.deepEqual(turnedOn.body.settings, { autoRemote: true })
  assert.deepEqual(await pins.settings(), { autoRemote: true })
})
