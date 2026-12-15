// Record mirror: a run copies trusted peers' published records into a temp store, from a fake IPFS and a fake
// peer route. No network connection is opened and nothing is written outside temp dirs.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { tmpDir } = require('./helpers/tmp-dir')

const { buildRecord, cidOf, verifyRecord } = require('../../server/services/federation/records/record-format')
const { createRecordStore, ORIGIN, PIN_AND_STORE_LOCK } = require('../../server/services/federation/records/record-store')
const { withLock } = require('../../server/lib/atomic-json')
const { createRecordMirror } = require('../../server/services/federation/records/record-mirror')
const { createRecordImporter } = require('../../server/services/federation/records/record-import')
const { createRecordService } = require('../../server/services/federation/records/record-service')
const { getScheduler } = require('../../server/services/scheduler')

const keyPair = (seed) => {
  const keys = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { author: bs58.encode(keys.publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys.secretKey)) }
}
const alice = keyPair(3)
const bob = keyPair(5)
const snapshot = (text) => ({ text, context: '', category: 'emergence', tags: ['a'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
let tick = 0
const make = (who, fields) => buildRecord({ author: who.author, createdAt: new Date(Date.UTC(2026, 11, 11, 0, 0, tick++)).toISOString(), prev: null, root: null, target: null, memory: null, note: null, ...fields }, who.sign)
// A chain of `n` publish records by `who`, oldest first, each naming the one before as prev
const chain = (who, n, prev = null) => {
  const records = []
  for (let i = 0; i < n; i++) records.push(make(who, { kind: 'publish', memory: snapshot(`r${i}`), prev: records.at(-1)?.cid ?? prev }))
  return records
}

const HEAD_PATH = '/api/federation/records/head'
const ROUTE = '/api/federation/records/'
const peer = (serverId, trustLevel = 'trusted', endpoint = `https://${serverId}.example`) => ({ serverId, trustLevel, endpoint, customName: `${serverId} name` })

// A mirror over a temp store. Each peer serves `heads` and the bytes of `records` on its route; IPFS holds `ipfs`.
function setup(t, { peers = [peer('void-a')], settings, storeNow, mirror: overrides = {} } = {}) {
  const logged = t.mock.method(console, 'log', () => {})
  const dir = tmpDir('record-mirror-', t)
  const store = createRecordStore({ dir: path.join(dir, 'records'), ...(storeNow && { now: storeNow }) })
  const file = path.join(dir, 'record-mirror.json')
  if (settings) fs.writeFileSync(file, JSON.stringify({ settings }))
  const ipfsBlocks = new Map()
  const served = new Map() // serverId -> { heads, blocks }
  const calls = { get: [], pin: [], add: [], unpin: [], fetch: [], applied: [], notified: [] }
  const behaviour = { pinnedBefore: new Set(), unpinError: null, pinError: null, addResult: null, onPin: null, headFails: new Set(), headAnswer: new Map(), apply: async (cid) => ({ cid, outcome: 'ignored' }), featuresOff: new Set() }
  const ipfs = {
    getBlock: async (cid, options) => {
      calls.get.push([cid, options])
      if (!ipfsBlocks.has(cid)) throw new Error('IPFS API timeout')
      return ipfsBlocks.get(cid)
    },
    pinCid: async (cid) => {
      calls.pin.push(cid)
      behaviour.onPin?.(cid)
      if (behaviour.pinError) throw behaviour.pinError
    },
    addRecord: async (bytes, cid) => {
      calls.add.push(cid)
      return behaviour.addResult ?? cidOf(bytes)
    },
    unpin: async (cid) => {
      calls.unpin.push(cid)
      if (behaviour.unpinError) throw behaviour.unpinError
    },
    pinnedCids: async () => {
      calls.pinnedReads = (calls.pinnedReads ?? 0) + 1
      return [...behaviour.pinnedBefore]
    }
  }
  const fetchPeer = async (target, requestPath, options) => {
    calls.fetch.push([target.serverId, requestPath, options])
    const peerServes = served.get(target.serverId) ?? { heads: [], blocks: new Map() }
    // A peer's HTTP reason phrase is its own text: peerRequest passes it on in `error`
    if (requestPath === HEAD_PATH && behaviour.headFails.has(target.serverId)) return { ok: false, status: 403, error: 'HTTP 403 \u001b[2Jforged\nline', text: '' }
    if (requestPath === HEAD_PATH && behaviour.headAnswer.has(target.serverId)) return { ok: true, status: 200, data: behaviour.headAnswer.get(target.serverId) }
    if (requestPath === HEAD_PATH) return { ok: true, status: 200, data: { success: true, heads: peerServes.heads } }
    const bytes = peerServes.blocks.get(requestPath.slice(ROUTE.length))
    return bytes ? { ok: true, status: 200, bytes } : { ok: false, status: 404, error: 'HTTP 404 Not Found' }
  }
  const serve = (serverId, heads, records = []) => {
    served.set(serverId, { heads, blocks: new Map(records.map((r) => [r.cid, r.bytes])) })
  }
  const inIpfs = (records) => records.forEach((r) => ipfsBlocks.set(r.cid, r.bytes))
  const mirror = createRecordMirror({
    store,
    ipfs,
    peers: { list: () => peers, known: () => peers.map((p) => p.serverId) },
    fetchPeer,
    applyMirrored: async (cid, options) => {
      calls.applied.push(cid)
      return behaviour.apply(cid, options)
    },
    lineageOf: (root) => createRecordService({ store, wallet: { author: () => null }, ipfs: {}, graph: {}, features: { isEnabled: () => true } }).lineageOf(root),
    notify: async (notification) => { calls.notified.push(notification) },
    features: { isEnabled: (id) => !behaviour.featuresOff.has(id) },
    file,
    now: () => new Date('2026-12-13T12:00:00.000Z'),
    ...overrides
  })
  const state = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const pendingCids = () => state().pendingApply.map((e) => e.cid)
  const cids = (records) => records.map((r) => r.cid)
  const blockFetches = () => calls.fetch.filter(([, p]) => p !== HEAD_PATH).map(([, p]) => p.slice(ROUTE.length))
  const routeBlocks = (serverId) => served.get(serverId).blocks
  const logLines = () => logged.mock.calls.map((c) => c.arguments.join(' '))
  return { logLines, store, file, mirror, calls, behaviour, serve, inIpfs, state, pendingCids, cids, blockFetches, ipfsBlocks, routeBlocks }
}

const head = (who, records) => ({ author: who.author, head: records.at(-1).cid, count: records.length })
const held = async (store, records) => Promise.all(records.map((r) => store.has(r.cid)))
const rejectsWith = (promise, status, pattern) => assert.rejects(promise, (e) => e.status === status && (pattern === undefined || pattern.test(e.message)))

test('a three-record chain is stored with the peer origin and pinned', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)

  const result = await ctx.mirror.runOnce()
  // The pin registry is read once for the peer's run, not once per record
  assert.equal(ctx.calls.pinnedReads, 1)
  assert.equal(result.stored, 3)
  assert.equal(result.stoppedForBudget, false)
  assert.deepEqual(result.peers, [{ serverId: 'void-a', result: 'ok', stored: 3, acted: 0 }])
  for (const r of records) assert.equal((await ctx.store.get(r.cid)).origin, 'peer:void-a')
  assert.deepEqual(ctx.calls.pin.sort(), ctx.cids(records).sort())
  assert.deepEqual(ctx.calls.add, [])
  // Every fetch is capped at one record's size and the setting's timeout
  for (const [, options] of ctx.calls.get) assert.deepEqual(options, { timeout: 30000, maxBytes: 65536 })
  const headCall = ctx.calls.fetch.find(([, p]) => p === HEAD_PATH)
  assert.deepEqual(headCall[2], { timeout: 30000, maxBytes: 65536 })
  const saved = ctx.state().peers['void-a']
  assert.deepEqual(saved, { lastRun: '2026-12-13T12:00:00.000Z', result: 'ok', stored: 3, error: null, resume: {} })
})

test('a second run stores nothing and fetches only the head answer', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  await ctx.mirror.runOnce()
  ctx.calls.get.length = 0
  ctx.calls.fetch.length = 0
  ctx.calls.pin.length = 0

  const result = await ctx.mirror.runOnce()
  assert.equal(result.stored, 0)
  assert.deepEqual(ctx.calls.get, [])
  assert.deepEqual(ctx.calls.pin, [])
  assert.deepEqual(ctx.calls.fetch.map(([id, p]) => [id, p]), [['void-a', HEAD_PATH]])
})

test('new records on top of a held chain are fetched down to the held one', async (t) => {
  const first = chain(alice, 2)
  const more = chain(alice, 2, first.at(-1).cid)
  const ctx = setup(t)
  ctx.inIpfs([...first, ...more])
  ctx.serve('void-a', [head(alice, first)])
  await ctx.mirror.runOnce()
  ctx.calls.get.length = 0
  ctx.serve('void-a', [head(alice, more)])

  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(ctx.calls.get.map(([cid]) => cid), ctx.cids(more).reverse())
})

test('bytes that do not verify end that author\'s walk; nothing is stored; other peers still run', async (t) => {
  const good = chain(alice, 2)
  const junk = Buffer.from('{"not":"a record"}')
  const junkCid = cidOf(junk)
  const other = chain(bob, 1)
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-b')] })
  // The peer serves bytes for the head CID that are another record's: they do not hash to the CID
  ctx.serve('void-a', [head(alice, good), { author: bob.author, head: junkCid, count: 1 }], [])
  ctx.serve('void-b', [head(bob, other)])
  ctx.inIpfs([...good, ...other])
  ctx.ipfsBlocks.set(junkCid, junk)
  const lying = chain(alice, 1)[0]
  ctx.ipfsBlocks.set(good[1].cid, lying.bytes)

  const result = await ctx.mirror.runOnce()
  const [a, b] = result.peers
  assert.equal(a.result, 'error')
  assert.equal(a.stored, 0)
  assert.match(a.error, new RegExp(`Record ${good[1].cid} does not verify`))
  assert.deepEqual(await held(ctx.store, [...good, lying]), [false, false, false])
  assert.equal(await ctx.store.has(junkCid), false)
  assert.deepEqual(b, { serverId: 'void-b', result: 'ok', stored: 1, acted: 0 })
  assert.equal(ctx.state().peers['void-a'].error, a.error)
})

test('a record by another author than the head\'s ends the walk and is not stored', async (t) => {
  const bobs = chain(bob, 1)
  const alices = chain(alice, 1, bobs[0].cid) // alice's record names bob's as prev
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, alices)])
  ctx.inIpfs([...alices, ...bobs])

  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.result, 'error')
  assert.equal(a.stored, 1)
  assert.match(a.error, new RegExp(`Record ${bobs[0].cid} is not by the author of its chain`))
  assert.equal(await ctx.store.has(alices[0].cid), true)
  assert.equal(await ctx.store.has(bobs[0].cid), false)
})

test('a prev chain that loops ends the walk with an error', async (t) => {
  // No real hash chain can loop, so verification is made to lie about r0's prev
  const records = chain(alice, 2)
  const verify = (bytes, cid) => {
    const verified = verifyRecord(bytes, cid)
    return cid === records[0].cid ? { ...verified, record: { ...verified.record, prev: records[1].cid } } : verified
  }
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-b')], mirror: { verify } })
  const other = chain(bob, 1)
  ctx.serve('void-a', [head(alice, records)])
  ctx.serve('void-b', [head(bob, other)])
  ctx.inIpfs([...records, ...other])

  const [a, b] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.result, 'error')
  assert.match(a.error, new RegExp(`Record ${records[1].cid} repeats in its chain`))
  assert.equal(b.result, 'ok')
})

test('a dropped record is not fetched again and the walk stops there', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  await ctx.mirror.runOnce()
  await ctx.mirror.dropRecord(records[2].cid)
  await ctx.mirror.dropRecord(records[1].cid)
  ctx.calls.get.length = 0
  ctx.calls.fetch.length = 0

  assert.equal((await ctx.mirror.runOnce()).stored, 0)
  assert.deepEqual(ctx.calls.get, [])
  assert.deepEqual(ctx.blockFetches(), [])

  // A newer record on top is fetched; the walk stops at the dropped one below it
  const newer = chain(alice, 1, records[2].cid)
  ctx.inIpfs(newer)
  ctx.serve('void-a', [head(alice, newer)])
  assert.equal((await ctx.mirror.runOnce()).stored, 1)
  assert.deepEqual(ctx.calls.get.map(([cid]) => cid), [newer[0].cid])
  assert.deepEqual(await held(ctx.store, records), [true, false, false])
})

test('a walk cut by the per-peer limit resumes below the cut on later runs', async (t) => {
  const records = chain(alice, 5)
  const ctx = setup(t, { settings: { maxPerPeer: 2 } })
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)

  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(await held(ctx.store, records), [false, false, false, true, true])
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[2].cid, failures: 0 }] })

  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(await held(ctx.store, records), [false, true, true, true, true])
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[0].cid, failures: 0 }] })

  assert.equal((await ctx.mirror.runOnce()).stored, 1)
  assert.deepEqual(await held(ctx.store, records), [true, true, true, true, true])
  assert.deepEqual(ctx.state().peers['void-a'].resume, {})
  // Applied oldest first within each run
  assert.deepEqual(ctx.calls.applied, [records[3], records[4], records[1], records[2], records[0]].map((r) => r.cid))
})

test('the limit counts records across authors and the next author starts from its head next run', async (t) => {
  const alices = chain(alice, 2)
  const bobs = chain(bob, 2)
  const ctx = setup(t, { settings: { maxPerPeer: 2 } })
  ctx.serve('void-a', [head(alice, alices), head(bob, bobs)])
  ctx.inIpfs([...alices, ...bobs])

  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(await held(ctx.store, bobs), [false, false])
  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(await held(ctx.store, [...alices, ...bobs]), [true, true, true, true])
})

test('a full budget stops the run before the record that would pass it, and notifies once', async (t) => {
  const MiB = 1048576
  const records = chain(alice, 2)
  const bobs = chain(bob, 1)
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-b')], settings: { maxBytes: MiB } })
  ctx.serve('void-a', [head(alice, records)])
  ctx.serve('void-b', [head(bob, bobs)])
  ctx.inIpfs([...records, ...bobs])
  // Mirrored records already use all but the newest record's size
  const usage = ctx.store.usage
  ctx.store.usage = async (query) => {
    const used = await usage(query)
    return { ...used, bytes: used.bytes + MiB - records[1].bytes.length }
  }

  const first = await ctx.mirror.runOnce()
  assert.equal(first.stoppedForBudget, true)
  assert.equal(first.stored, 1)
  assert.deepEqual(first.peers.map((p) => p.serverId), ['void-a'])
  assert.deepEqual(await held(ctx.store, [...records, ...bobs]), [false, true, false])
  assert.equal(ctx.calls.notified.length, 1)
  const { body, ...notification } = ctx.calls.notified[0]
  assert.equal(typeof body, 'string')
  assert.deepEqual(notification, {
    title: 'Record mirroring stopped: storage budget is full',
    priority: 'normal',
    source: 'core:records',
    dedupKey: 'record-mirror-budget',
    link: '/federation?tab=records'
  })
  assert.equal(ctx.state().budgetNotified, true)
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[0].cid, failures: 0 }] })

  // Still full: stopped again, no second notification
  const second = await ctx.mirror.runOnce()
  assert.equal(second.stoppedForBudget, true)
  assert.equal(second.stored, 0)
  assert.equal(ctx.calls.notified.length, 1)

  // Room again: the run finishes, the resume point is fetched and the flag is cleared
  ctx.store.usage = usage
  const third = await ctx.mirror.runOnce()
  assert.equal(third.stoppedForBudget, false)
  assert.deepEqual(await held(ctx.store, [...records, ...bobs]), [true, true, true])
  assert.equal(ctx.state().budgetNotified, false)
  assert.equal(ctx.calls.notified.length, 1)
})

test('after the first IPFS failure the peer\'s records come from its route, verified the same way', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-b')] })
  ctx.serve('void-a', [head(alice, records)], records)
  const bobs = chain(bob, 1)
  ctx.serve('void-b', [head(bob, bobs)])
  ctx.inIpfs(bobs)

  const [a, b] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.stored, 3)
  // One IPFS attempt for void-a, then the route for every record; void-b still tries IPFS first
  assert.deepEqual(ctx.calls.get.map(([cid]) => cid), [records[2].cid, bobs[0].cid])
  assert.deepEqual(ctx.blockFetches(), ctx.cids(records).reverse())
  for (const [, p, options] of ctx.calls.fetch.filter(([, p]) => p !== HEAD_PATH)) assert.deepEqual(options, { raw: true, maxBytes: 65536, timeout: 30000 }, p)
  // Bytes from the route are added to IPFS (not pinned by CID), and stored
  assert.deepEqual(ctx.calls.add, ctx.cids(records).reverse())
  assert.deepEqual(ctx.calls.pin, [bobs[0].cid])
  assert.equal(b.stored, 1)
})

test('route bytes that do not verify against the CID are not stored', async (t) => {
  const records = chain(alice, 2)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)], records)
  // Nothing in IPFS; the route answers the head CID with the other record's bytes
  ctx.routeBlocks('void-a').set(records[1].cid, records[0].bytes)

  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.result, 'error')
  assert.match(a.error, new RegExp(`Record ${records[1].cid} does not verify`))
  assert.deepEqual(ctx.calls.add, [])
  assert.deepEqual(await held(ctx.store, records), [false, false])
})

test('route bytes whose IPFS add gives another CID end the peer\'s run', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)], records)
  ctx.behaviour.addResult = 'bafkreiother'

  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.result, 'error')
  assert.equal(a.error, `IPFS added ${records[0].cid} as bafkreiother`)
  assert.equal(await ctx.store.has(records[0].cid), false)
})

test('a pin failure ends the peer\'s run with that error', async (t) => {
  const alices = chain(alice, 1)
  const bobs = chain(bob, 1)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, alices), head(bob, bobs)])
  ctx.inIpfs([...alices, ...bobs])
  ctx.behaviour.pinError = new Error('pin refused')

  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.result, 'error')
  assert.equal(a.error, `Could not pin ${alices[0].cid}`)
  assert.deepEqual(ctx.calls.pin, [alices[0].cid])
  assert.equal(await ctx.store.has(alices[0].cid), false)
})

test('a head request that fails is the peer\'s error; other peers run', async (t) => {
  const bobs = chain(bob, 1)
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-b')] })
  ctx.serve('void-b', [head(bob, bobs)])
  ctx.inIpfs(bobs)
  ctx.behaviour.headFails.add('void-a')

  const [a, b] = (await ctx.mirror.runOnce()).peers
  assert.deepEqual(a, { serverId: 'void-a', result: 'error', stored: 0, acted: 0, error: 'Head request failed: HTTP 403' })
  assert.equal(b.stored, 1)
})

test('at most 8 heads are taken; malformed heads and blocked authors are ignored', async (t) => {
  const alices = chain(alice, 1)
  const bobs = chain(bob, 1)
  const ctx = setup(t)
  await ctx.mirror.blockAuthor(bob.author)
  const filler = Array.from({ length: 7 }, () => ({ author: 'x', head: 'not-a-cid' }))
  ctx.serve('void-a', [head(bob, bobs), { author: alice.author, head: 'bafy-not-a-record-cid' }, ...filler.slice(0, 6), head(alice, alices)])
  ctx.inIpfs([...alices, ...bobs])

  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.stored, 0)
  assert.deepEqual(ctx.calls.get, [])

  ctx.serve('void-a', [head(bob, bobs), head(alice, alices)])
  const [again] = (await ctx.mirror.runOnce()).peers
  assert.equal(again.stored, 1)
  assert.equal(await ctx.store.has(bobs[0].cid), false)
  assert.equal(await ctx.store.has(alices[0].cid), true)
})

test('mode off and the ipfs feature off skip every peer and store nothing', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-v', 'verified')] })
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)

  ctx.behaviour.featuresOff.add('ipfs')
  const ipfsOff = await ctx.mirror.runOnce()
  assert.deepEqual(ipfsOff.peers, [{ serverId: 'void-a', result: 'skipped', stored: 0, acted: 0, error: 'The IPFS feature is off' }])
  assert.equal(ctx.state().peers['void-a'].result, 'skipped')
  ctx.behaviour.featuresOff.clear()

  await ctx.mirror.updateSettings({ mode: 'off' })
  const off = await ctx.mirror.runOnce()
  assert.deepEqual(off, { peers: [], stored: 0, stoppedForBudget: false, retried: { applied: 0, acted: 0 } })
  assert.deepEqual(ctx.calls.fetch, [])
  assert.equal(await ctx.store.has(records[0].cid), false)
})

test('a verified peer is mirrored only in mode verified; blocked and relay-only peers never', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t, { peers: [peer('void-v', 'verified'), peer('void-x', 'blocked'), peer('void-s', 'seen'), peer('void-r', 'trusted', 'relay://void-r')] })
  ctx.serve('void-v', [head(alice, records)])
  ctx.serve('void-x', [head(alice, records)])
  ctx.serve('void-r', [head(alice, records)])
  ctx.inIpfs(records)

  const trusted = await ctx.mirror.runOnce()
  assert.deepEqual(trusted.peers, [{ serverId: 'void-r', result: 'skipped', stored: 0, acted: 0, error: 'no direct address' }])
  assert.equal(await ctx.store.has(records[0].cid), false)

  await ctx.mirror.updateSettings({ mode: 'verified' })
  const verified = await ctx.mirror.runOnce()
  assert.deepEqual(verified.peers.map((p) => [p.serverId, p.result, p.stored]), [['void-v', 'ok', 1], ['void-r', 'skipped', 0]])
  assert.equal((await ctx.store.get(records[0].cid)).origin, 'peer:void-v')
  assert.deepEqual(ctx.calls.fetch.map(([id]) => id), ['void-v'])

  const status = await ctx.mirror.status()
  assert.deepEqual(status.peers.map((p) => p.serverId), ['void-v', 'void-r'])
  assert.deepEqual(status.peers[0], { serverId: 'void-v', name: 'void-v name', trustLevel: 'verified', lastRun: '2026-12-13T12:00:00.000Z', result: 'ok', stored: 1, error: null })
  assert.deepEqual(status.usage, { count: 1, bytes: records[0].bytes.length })
  assert.equal(status.settings.mode, 'verified')
  assert.deepEqual(status.blockedAuthors, [])
})

test('applyMirrored runs oldest first after the walks; edit-held and withdrawn count as acted; a rejection does not fail the run', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  ctx.behaviour.apply = async (cid) => {
    if (cid === records[1].cid) throw new Error('graph down')
    return { cid, outcome: cid === records[2].cid ? 'withdrawn' : 'ignored' }
  }

  const result = await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, ctx.cids(records))
  assert.deepEqual(result.peers, [{ serverId: 'void-a', result: 'ok', stored: 3, acted: 1 }])
})

test('an aborted signal stops before the next fetch and saves where to resume', async (t) => {
  const records = chain(alice, 3)
  const controller = new AbortController()
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  ctx.behaviour.onPin = () => controller.abort() // aborted while the first record is stored

  const result = await ctx.mirror.runOnce({ signal: controller.signal })
  assert.equal(result.stored, 1)
  assert.deepEqual(ctx.calls.get.map(([cid]) => cid), [records[2].cid])
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[1].cid, failures: 0 }] })

  // Aborted from the start: not even the head is asked for
  ctx.calls.fetch.length = 0
  await ctx.mirror.runOnce({ signal: controller.signal })
  assert.deepEqual(ctx.calls.fetch, [])

  // The next run picks up below the cut
  ctx.behaviour.onPin = null
  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(ctx.state().peers['void-a'].resume, {})
})

test('dropRecord unpins then drops; unpinned is false when unpin rejects; refused drops unpin nothing', async (t) => {
  const records = chain(alice, 2)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  await ctx.mirror.runOnce()

  assert.deepEqual(await ctx.mirror.dropRecord(records[1].cid), { cid: records[1].cid, bytes: records[1].bytes.length, unpinned: true })
  assert.deepEqual(ctx.calls.unpin, [records[1].cid])
  assert.equal(await ctx.store.has(records[1].cid), false)
  assert.equal(await ctx.store.wasDropped(records[1].cid), true)

  ctx.behaviour.unpinError = new Error('IPFS down')
  assert.deepEqual(await ctx.mirror.dropRecord(records[0].cid), { cid: records[0].cid, bytes: records[0].bytes.length, unpinned: false })
  assert.equal(await ctx.store.has(records[0].cid), false)

  const own = chain(bob, 1)[0]
  await ctx.store.add({ cid: own.cid, bytes: own.bytes, origin: ORIGIN.OWN })
  ctx.calls.unpin.length = 0
  await rejectsWith(ctx.mirror.dropRecord(own.cid), 409, /Only a mirrored record can be dropped/)
  await rejectsWith(ctx.mirror.dropRecord(records[0].cid), 404, /Record not found/)
  assert.deepEqual(ctx.calls.unpin, [])
  assert.equal(await ctx.store.has(own.cid), true)
})

test('dropAuthor drops every mirrored record by that author and leaves own and cid-import ones', async (t) => {
  const mirrored = chain(alice, 2)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, mirrored)])
  ctx.inIpfs(mirrored)
  await ctx.mirror.runOnce()
  const imported = make(alice, { kind: 'publish', memory: snapshot('imported') })
  const own = make(alice, { kind: 'publish', memory: snapshot('own') })
  const bobs = chain(bob, 1)
  await ctx.store.add({ cid: imported.cid, bytes: imported.bytes, origin: ORIGIN.CID_IMPORT })
  await ctx.store.add({ cid: own.cid, bytes: own.bytes, origin: ORIGIN.OWN })
  await ctx.store.add({ cid: bobs[0].cid, bytes: bobs[0].bytes, origin: 'peer:void-a' })

  const result = await ctx.mirror.dropAuthor(alice.author)
  assert.deepEqual(result, { count: 2, bytes: mirrored[0].bytes.length + mirrored[1].bytes.length, kept: 0 })
  assert.deepEqual(await held(ctx.store, [...mirrored, imported, own, ...bobs]), [false, false, true, true, true])
  assert.deepEqual(ctx.calls.unpin.sort(), ctx.cids(mirrored).sort())
  await rejectsWith(ctx.mirror.dropAuthor('not base58!'), 400)
})

// Alice's record that a memory here was imported from, a correction and a withdrawal of it, a note on it by Bob,
// and an unrelated record of hers, all mirrored
const inUseFixture = async (t, rootsInUse) => {
  const root = make(alice, { kind: 'publish', memory: snapshot('imported') })
  const patch = make(alice, { kind: 'patch', prev: root.cid, root: root.cid, target: root.cid, memory: snapshot('corrected') })
  const gone = make(alice, { kind: 'invalidate', prev: patch.cid, root: root.cid, target: root.cid })
  const note = make(bob, { kind: 'annotate', root: root.cid, target: root.cid, note: 'A note.' })
  // Bob's patch and withdrawal of Alice's root: the lineage never counts them
  const bobPatch = make(bob, { kind: 'patch', root: root.cid, target: root.cid, memory: snapshot('not hers') })
  const bobGone = make(bob, { kind: 'invalidate', prev: bobPatch.cid, root: root.cid, target: root.cid })
  const unrelated = make(alice, { kind: 'publish', prev: gone.cid, memory: snapshot('other') })
  const asked = []
  const ctx = setup(t, { mirror: { rootsInUse: async (roots) => { asked.push(roots); return rootsInUse(roots) } } })
  for (const r of [root, patch, gone, note, bobPatch, bobGone, unrelated]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  return { ctx, root, patch, gone, note, bobPatch, bobGone, unrelated, asked }
}

test('dropRecord keeps the root, versions and withdrawal of a record a memory depends on, and drops a note or another author\'s records on it', async (t) => {
  const { ctx, root, patch, gone, note, bobPatch, bobGone } = await inUseFixture(t, async (roots) => new Set(roots))
  for (const r of [root, patch, gone]) await rejectsWith(ctx.mirror.dropRecord(r.cid), 409, /A memory on this server depends on this record/)
  assert.deepEqual(ctx.calls.unpin, [])
  assert.deepEqual(await held(ctx.store, [root, patch, gone]), [true, true, true])
  assert.equal((await ctx.mirror.dropRecord(note.cid)).cid, note.cid)
  assert.equal((await ctx.mirror.dropRecord(bobPatch.cid)).cid, bobPatch.cid)
  assert.equal((await ctx.mirror.dropRecord(bobGone.cid)).cid, bobGone.cid)
})

test('dropAuthor drops another author\'s patches and withdrawals of a root a memory depends on', async (t) => {
  const { ctx, root, bobPatch, bobGone, note } = await inUseFixture(t, async (roots) => new Set(roots))
  assert.deepEqual(await ctx.mirror.dropAuthor(bob.author), { count: 3, bytes: note.bytes.length + bobPatch.bytes.length + bobGone.bytes.length, kept: 0 })
  assert.deepEqual(await held(ctx.store, [root, bobPatch, bobGone, note]), [true, false, false, false])
})

test('a correction by the root\'s author stays protected after the root itself was dropped', async (t) => {
  const { ctx, root, patch } = await inUseFixture(t, async (roots) => new Set(roots))
  await ctx.store.drop(root.cid)
  await rejectsWith(ctx.mirror.dropRecord(patch.cid), 409, /depends on this record/)
})

test('a drop waits for an approval holding the pin-and-store lock and then sees the memory it pointed', async (t) => {
  const pointed = new Set()
  const { ctx, root, unrelated } = await inUseFixture(t, async (roots) => new Set(roots.filter((r) => pointed.has(r))))
  let release
  // An inbox approval of the root: it holds the lock while it points its new memory at the root
  const approval = withLock(PIN_AND_STORE_LOCK, () => new Promise((resolve) => { release = resolve }).then(() => pointed.add(root.cid)))
  const drop = ctx.mirror.dropRecord(root.cid)
  const dropAll = ctx.mirror.dropAuthor(alice.author)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(ctx.calls.unpin, [], 'nothing dropped while the approval holds the lock')
  release()
  await approval
  await rejectsWith(drop, 409, /depends on this record/)
  const result = await dropAll
  assert.equal(result.kept, 3)
  assert.deepEqual(await held(ctx.store, [root, unrelated]), [true, false])
})

test('dropRecord refuses with 503 and unpins nothing when the graph cannot say', async (t) => {
  const { ctx, root, note } = await inUseFixture(t, async () => { throw new Error('graph down') })
  await rejectsWith(ctx.mirror.dropRecord(root.cid), 503, /memory graph is not reachable/)
  assert.deepEqual(ctx.calls.unpin, [])
  // A note is not depended on: the graph is not asked
  assert.equal((await ctx.mirror.dropRecord(note.cid)).cid, note.cid)
})

test('dropAuthor drops the rest of the author\'s records and counts the ones a memory depends on as kept', async (t) => {
  const { ctx, root, patch, gone, unrelated, note, asked } = await inUseFixture(t, async (roots) => new Set(roots.filter((r) => r !== roots.at(-1))))
  const result = await ctx.mirror.dropAuthor(alice.author)
  assert.deepEqual(asked, [[root.cid, unrelated.cid]])
  assert.deepEqual(result, { count: 1, bytes: unrelated.bytes.length, kept: 3 })
  assert.deepEqual(await held(ctx.store, [root, patch, gone, unrelated, note]), [true, true, true, false, true])
})

test('settings: defaults, bounds and unknown keys', async (t) => {
  const ctx = setup(t)
  assert.deepEqual(await ctx.mirror.getSettings(), { mode: 'trusted', maxBytes: 268435456, maxPerPeer: 500, fetchTimeoutMs: 30000, autoPropose: false, burnToPropose: false })

  const ok = await ctx.mirror.updateSettings({ mode: 'verified', maxBytes: 1048576, maxPerPeer: 5000, fetchTimeoutMs: 120000, autoPropose: true })
  assert.deepEqual(ok, { mode: 'verified', maxBytes: 1048576, maxPerPeer: 5000, fetchTimeoutMs: 120000, autoPropose: true, burnToPropose: false })
  assert.deepEqual(await ctx.mirror.getSettings(), ok)
  assert.deepEqual(await ctx.mirror.updateSettings({ maxBytes: 17179869184, maxPerPeer: 1, fetchTimeoutMs: 1000, autoPropose: false }), { mode: 'verified', maxBytes: 17179869184, maxPerPeer: 1, fetchTimeoutMs: 1000, autoPropose: false, burnToPropose: false })

  const bad = [
    [{ mode: 'all' }, /mode/],
    [{ maxBytes: 1048575 }, /maxBytes/],
    [{ maxBytes: 17179869185 }, /maxBytes/],
    [{ maxBytes: 2097152.5 }, /maxBytes/],
    [{ maxBytes: '2097152' }, /maxBytes/],
    [{ maxPerPeer: 0 }, /maxPerPeer/],
    [{ maxPerPeer: 5001 }, /maxPerPeer/],
    [{ fetchTimeoutMs: 999 }, /fetchTimeoutMs/],
    [{ fetchTimeoutMs: 120001 }, /fetchTimeoutMs/],
    [{ autoPropose: 'true' }, /autoPropose/],
    [{ autoPropose: 1 }, /autoPropose/],
    [{ budget: 5 }, /budget/],
    [{ constructor: 5 }, /constructor/],
    [{ toString: 5 }, /toString/],
    [JSON.parse('{"__proto__": 5}'), /__proto__/],
    [null, /settings/],
    [[], /settings/]
  ]
  for (const [patch, pattern] of bad) await rejectsWith(ctx.mirror.updateSettings(patch), 400, pattern)
  // A refused patch changes nothing, also its valid keys
  await rejectsWith(ctx.mirror.updateSettings({ maxPerPeer: 7, mode: 'nope' }), 400, /mode/)
  assert.equal((await ctx.mirror.getSettings()).maxPerPeer, 1)
})

test('blocked authors: validated, at most 1000, and unblockable', async (t) => {
  const ctx = setup(t)
  assert.deepEqual(await ctx.mirror.blockAuthor(alice.author), [alice.author])
  assert.deepEqual(await ctx.mirror.blockAuthor(alice.author), [alice.author])
  assert.equal(await ctx.mirror.isBlocked(alice.author), true)
  assert.equal(await ctx.mirror.isBlocked(bob.author), false)
  assert.deepEqual(await ctx.mirror.blockedAuthors(), [alice.author])
  assert.deepEqual(await ctx.mirror.unblockAuthor(alice.author), [])
  assert.equal(await ctx.mirror.isBlocked(alice.author), false)

  for (const author of ['', 'short', '0OIl'.repeat(10), 'x'.repeat(45), 42]) await rejectsWith(ctx.mirror.blockAuthor(author), 400)
  await rejectsWith(ctx.mirror.unblockAuthor('short'), 400)

  const many = Array.from({ length: 1000 }, (_, i) => bs58.encode(Buffer.alloc(32, i % 256).fill(Math.floor(i / 256), 0, 1)))
  fs.writeFileSync(ctx.file, JSON.stringify({ blockedAuthors: many }))
  await rejectsWith(ctx.mirror.blockAuthor(bob.author), 409)
  assert.deepEqual(await ctx.mirror.blockAuthor(many[5]), many)
})

test('start and stop register and remove the 6-hour federation job', async (t) => {
  const ctx = setup(t)
  ctx.mirror.start()
  ctx.mirror.start()
  const job = getScheduler().get('federation-record-mirror')
  assert.equal(job.trigger, 'every 6h')
  assert.equal(job.owner, 'core')
  assert.equal(job.feature, 'federation')
  assert.equal(job.name, 'Mirror peers\' published records')
  ctx.mirror.stop()
  assert.equal(getScheduler().get('federation-record-mirror'), null)
})

test('a resume point the peer never serves does not stop the head walk; the limit counts both walks', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t, { settings: { maxPerPeer: 1 } })
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs([records[2]]) // r1 and r0 are lost on the peer: neither IPFS nor its route serves them
  assert.equal((await ctx.mirror.runOnce()).stored, 1)
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[1].cid, failures: 0 }] })

  // The peer's route serves everything but the lost ones; IPFS has none of the new ones
  const newer = chain(alice, 2, records[2].cid)
  ctx.serve('void-a', [head(alice, newer)], newer)
  await ctx.mirror.updateSettings({ maxPerPeer: 2 })
  ctx.calls.get.length = 0
  const [a] = (await ctx.mirror.runOnce()).peers
  // The resume walk fails, the head walk still runs, and the head is stored
  assert.equal(a.result, 'error')
  assert.equal(a.error, `Could not fetch ${records[1].cid}: HTTP 404`)
  assert.equal(a.stored, 2)
  assert.deepEqual(await held(ctx.store, newer), [true, true])
  // The resume point's IPFS failure did not move the run to the route: the head walk tried IPFS first
  assert.deepEqual(ctx.calls.get.map(([cid]) => cid), [records[1].cid, newer[1].cid])
  // The head walk reached a held record: the failed resume point stays, with its failure counted
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[1].cid, failures: 1 }] })

  // Limit 1 shared by both walks: the stuck resume walk stores nothing, the head walk stores one and is cut
  const more = chain(alice, 2, newer[1].cid)
  ctx.serve('void-a', [head(alice, more)], more)
  ctx.inIpfs(more)
  await ctx.mirror.updateSettings({ maxPerPeer: 1 })
  ctx.calls.get.length = 0
  const [b] = (await ctx.mirror.runOnce()).peers
  assert.equal(b.stored, 1)
  assert.deepEqual(await held(ctx.store, more), [false, true])
  // A resume point that failed before is asked of the route only: no IPFS timeout for it
  assert.deepEqual(ctx.calls.get.map(([cid]) => cid), [more[1].cid])
  // The head walk's cut is added beside the stuck point, so the records below either are still fetched
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[1].cid, failures: 2 }, { cid: more[0].cid, failures: 0 }] })
  assert.equal((await ctx.mirror.runOnce()).stored, 1)
  assert.deepEqual(await held(ctx.store, more), [true, true])
  assert.deepEqual(ctx.state().peers['void-a'].resume, { [alice.author]: [{ cid: records[1].cid, failures: 3 }] })

  // Given up after five failed fetches in a row, with a log line
  await ctx.mirror.runOnce()
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().peers['void-a'].resume, {})
  assert.ok(ctx.logLines().some((line) => line.includes(`resume point ${records[1].cid} given up after 5 failed fetches`)))
})

test('a resume point that reappears is walked; at most 4 points per author are kept; a saved single CID still reads', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  // The format an earlier version saved: one CID per author
  fs.writeFileSync(ctx.file, JSON.stringify({ peers: { 'void-a': { resume: { [alice.author]: records[1].cid } } } }))
  ctx.serve('void-a', [head(alice, [records[2]])])
  ctx.inIpfs(records)
  await ctx.store.add({ cid: records[2].cid, bytes: records[2].bytes, origin: 'peer:void-a' })
  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(await held(ctx.store, records), [true, true, true])
  assert.deepEqual(ctx.state().peers['void-a'].resume, {})

  const lost = Array.from({ length: 6 }, (_, i) => ({ cid: cidOf(Buffer.from(`lost ${i}`)), failures: 1 }))
  fs.writeFileSync(ctx.file, JSON.stringify({ peers: { 'void-a': { resume: { [alice.author]: lost } } } }))
  await ctx.mirror.runOnce()
  // Only the newest 4 are read; each failed once more
  assert.deepEqual(ctx.state().peers['void-a'].resume[alice.author], lost.slice(-4).map(({ cid }) => ({ cid, failures: 2 })))
})

test('text a peer writes never reaches the error, the state file, status() or a log line', async (t) => {
  const forged = 'boom\n\u001b[31m🪞 Mirror void-z: 999 stored\u001b[0m'
  const badId = 'void\n\u001b[31mbad'
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-b'), peer('void-c'), peer(badId)] })
  ctx.behaviour.headAnswer.set('void-a', { success: false, error: forged })
  ctx.behaviour.headFails.add('void-b')
  const records = chain(alice, 1)
  ctx.serve('void-c', [head(alice, records), { author: `${forged}`, head: forged }])

  const result = await ctx.mirror.runOnce()
  const byId = Object.fromEntries(result.peers.map((p) => [p.serverId, p]))
  assert.equal(byId['void-a'].error, 'Head request failed: not a head answer')
  assert.equal(byId['void-b'].error, 'Head request failed: HTTP 403')
  assert.equal(byId['void-c'].error, `Could not fetch ${records[0].cid}: HTTP 404`)
  assert.equal(byId[badId].result, 'skipped')
  assert.equal(byId[badId].error, 'server id cannot name a record origin')

  const saved = fs.readFileSync(ctx.file, 'utf8')
  const logs = ctx.logLines().join('\n')
  for (const text of [saved, logs]) assert.doesNotMatch(text, /boom|\u001b|999 stored|bad/)
  // status() lists the peers from the peer list (the bad id among them, as the Network tab does); no head text
  const status = await ctx.mirror.status()
  assert.doesNotMatch(JSON.stringify(status.peers.map((p) => p.error)), /boom|\u001b|999 stored/)
  assert.deepEqual(Object.keys(ctx.state().peers).sort(), ['void-a', 'void-b', 'void-c'])
})

test('a peer whose server id is a prototype name gets its own state entry', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t, { peers: [peer('__proto__'), peer('constructor')] })
  ctx.serve('__proto__', [head(alice, records)])
  ctx.inIpfs(records)

  const result = await ctx.mirror.runOnce()
  assert.deepEqual(result.peers.map((p) => [p.serverId, p.result, p.stored]), [['__proto__', 'ok', 1], ['constructor', 'ok', 0]])
  const saved = ctx.state().peers
  assert.equal(Object.hasOwn(saved, '__proto__'), true)
  assert.equal(saved['__proto__'].stored, 1)
  const status = await ctx.mirror.status()
  assert.deepEqual(status.peers.map((p) => [p.serverId, p.stored]), [['__proto__', 1], ['constructor', 0]])
})

test('a withdrawal mirrored while Neo4j is down is retried by a later run: marked and notified once, then off the list', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Imported earlier') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid, note: 'Wrong.' })
  // The real importer over the mirror's store, with a fake graph that holds the memory imported from p
  let ctx
  const graphUp = { value: false }
  const imported = [{ id: 'mem_p', withdrawnAt: null, keptAt: null, head: p.cid, text: 'Imported earlier' }]
  const calls = { withdrawn: [], notified: [] }
  const importer = () => ctx.importer
  ctx = setup(t, { mirror: { applyMirrored: (cid) => importer().applyMirrored(cid) } })
  const features = { isEnabled: () => true }
  ctx.importer = createRecordImporter({
    store: ctx.store,
    ipfs: {},
    records: createRecordService({ store: ctx.store, wallet: { author: () => null }, ipfs: {}, graph: {}, features }),
    inbox: { list: async () => ({ items: [] }), propose: async () => ({ held: [], skipped: [] }) },
    graph: {
      isAvailable: async () => graphUp.value,
      memoriesByRoot: async (root) => (root === p.cid ? imported.map((m) => ({ ...m })) : []),
      markWithdrawn: async (root, at) => {
        calls.withdrawn.push([root, at])
        imported[0].withdrawnAt = at
      }
    },
    notify: async (n) => { calls.notified.push(n) },
    features
  })
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.CID_IMPORT })
  ctx.serve('void-a', [head(alice, [p, w])])
  ctx.inIpfs([w])

  const down = await ctx.mirror.runOnce()
  assert.equal(down.stored, 1)
  assert.equal(down.peers[0].acted, 0)
  assert.equal((await ctx.store.get(w.cid)).origin, 'peer:void-a')
  assert.deepEqual(ctx.pendingCids(), [w.cid])
  assert.equal((await ctx.mirror.status()).pendingApply, 1)
  assert.deepEqual(calls.withdrawn, [])

  graphUp.value = true
  const up = await ctx.mirror.runOnce()
  assert.equal(up.stored, 0)
  assert.deepEqual(up.retried, { applied: 1, acted: 1 })
  assert.deepEqual(calls.withdrawn, [[p.cid, w.record.createdAt]])
  assert.equal(calls.notified.length, 1)
  assert.deepEqual(ctx.pendingCids(), [])
  assert.equal((await ctx.mirror.status()).pendingApply, 0)

  const again = await ctx.mirror.runOnce()
  assert.deepEqual(again.retried, { applied: 0, acted: 0 })
  assert.equal(calls.notified.length, 1)
})

test('a rejected apply is retried next run before any peer is asked; the log names the cid and error kind only', async (t) => {
  const records = chain(alice, 2)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  ctx.behaviour.apply = async (cid) => {
    if (cid === records[0].cid) throw Object.assign(new Error('secret memory text'), { status: 409 })
    if (cid === records[1].cid) throw new TypeError('more secret text')
    return { cid, outcome: 'ignored' }
  }
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.pendingCids(), ctx.cids(records))
  const logs = ctx.logLines().join('\n')
  assert.match(logs, new RegExp(`record ${records[0].cid} could not be applied \\(409\\)`))
  assert.match(logs, new RegExp(`record ${records[1].cid} could not be applied \\(TypeError\\)`))
  assert.doesNotMatch(logs, /secret/)

  ctx.calls.applied.length = 0
  ctx.calls.fetch.length = 0
  const order = []
  ctx.behaviour.apply = async (cid) => {
    order.push(['apply', ctx.calls.fetch.length])
    return { cid, outcome: cid === records[0].cid ? 'withdrawn' : 'stored' }
  }
  const result = await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, ctx.cids(records))
  assert.deepEqual(order, [['apply', 0], ['apply', 0]], 'retried before the head request')
  // stored did nothing for the owner, so it is not counted as acted
  assert.deepEqual(result.retried, { applied: 2, acted: 1 })
  assert.deepEqual(ctx.pendingCids(), [])
})

test('ignored answers are not pending; a retry answer stops the retries for that run; acted counts edit-held and withdrawn only', async (t) => {
  const records = chain(alice, 4)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  const answers = { [records[0].cid]: 'edit-held', [records[1].cid]: 'stored', [records[2].cid]: 'ignored', [records[3].cid]: 'withdrawn' }
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: answers[cid] })
  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.acted, 2)
  assert.deepEqual(ctx.pendingCids(), [])

  // Three pending; the first answers retry again (the graph is still down): the others are not tried this run
  const more = chain(alice, 3, records[3].cid)
  ctx.serve('void-a', [head(alice, more)])
  ctx.inIpfs(more)
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.pendingCids(), ctx.cids(more))
  ctx.calls.applied.length = 0
  const result = await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, [more[0].cid])
  assert.deepEqual(result.retried, { applied: 0, acted: 0 })
  assert.deepEqual(ctx.pendingCids(), ctx.cids(more))
})

test('the pending list keeps the newest 1000 and logs how many were dropped; bad saved values are dropped on read', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  await ctx.store.add({ cid: records[0].cid, bytes: records[0].bytes, origin: 'peer:void-a' })
  const filler = Array.from({ length: 999 }, (_, i) => cidOf(Buffer.from(`not held ${i}`)))
  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: [records[0].cid, ...filler] }))
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  // The held first one answers retry, so the 999 behind it are not looked at this run
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  await ctx.mirror.runOnce()
  const pending = ctx.pendingCids()
  assert.equal(pending.length, 1000)
  assert.deepEqual(pending.slice(-2), [records[1].cid, records[2].cid])
  assert.deepEqual(pending.slice(0, 2), filler.slice(1, 3))
  assert.ok(ctx.logLines().some((line) => /2 records dropped from the retry list/.test(line)))

  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: [42, 'not-a-cid', records[1].cid, records[1].cid, null] }))
  assert.equal((await ctx.mirror.status()).pendingApply, 1)
  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: 'nope' }))
  assert.equal((await ctx.mirror.status()).pendingApply, 0)
})

test('a pending record that is dropped, or no longer held, leaves the list', async (t) => {
  const records = chain(alice, 2)
  const bobs = chain(bob, 1)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records), head(bob, bobs)])
  ctx.inIpfs([...records, ...bobs])
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.pendingCids(), [...ctx.cids(records), bobs[0].cid])

  await ctx.mirror.dropRecord(records[1].cid)
  assert.deepEqual(ctx.pendingCids(), [records[0].cid, bobs[0].cid])
  await ctx.mirror.dropAuthor(bob.author)
  assert.deepEqual(ctx.pendingCids(), [records[0].cid])

  // A CID the store does not hold leaves the list on the next run without being applied
  const unheld = cidOf(Buffer.from('never held'))
  fs.writeFileSync(ctx.file, JSON.stringify({ ...ctx.state(), pendingApply: [unheld, records[0].cid] }))
  ctx.calls.applied.length = 0
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored' })
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, [records[0].cid])
  assert.deepEqual(ctx.pendingCids(), [])
})

test('mirrored and authors list peer-origin records only: newest first, grouped by author, largest first, limited', async (t) => {
  const ctx = setup(t)
  const a = chain(alice, 2)
  const b = chain(bob, 1)
  const own = make(alice, { kind: 'publish', memory: snapshot('own') })
  const imported = make(bob, { kind: 'publish', memory: snapshot('imported') })
  for (const r of [...a, ...b]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  await ctx.store.add({ cid: own.cid, bytes: own.bytes, origin: ORIGIN.OWN })
  await ctx.store.add({ cid: imported.cid, bytes: imported.bytes, origin: ORIGIN.CID_IMPORT })

  const all = await ctx.mirror.mirrored({ limit: 500 })
  assert.deepEqual(all.map((e) => e.cid).sort(), [...ctx.cids(a), ...ctx.cids(b)].sort())
  assert.ok(all.every((e, i) => i === 0 || all[i - 1].at >= e.at))
  assert.deepEqual((await ctx.mirror.mirrored({ author: bob.author, limit: 500 })).map((e) => e.cid), ctx.cids(b))
  assert.equal((await ctx.mirror.mirrored({ limit: 1 })).length, 1)

  const aBytes = a[0].bytes.length + a[1].bytes.length
  const expected = [{ author: alice.author, count: 2, bytes: aBytes }, { author: bob.author, count: 1, bytes: b[0].bytes.length }]
  assert.deepEqual(await ctx.mirror.authors({ limit: 200 }), expected.sort((x, y) => y.bytes - x.bytes))
  assert.equal((await ctx.mirror.authors({ limit: 1 })).length, 1)
})

// A mirror whose applyMirrored is the real importer over the mirror's store, with a fake graph (up or down) that
// holds the memories in `imported` (by root), an inbox that records proposals, and the mirror's own blocked list
function withImporter(t, { imported = [], settings, peers, pendingItems = [] } = {}) {
  const graphUp = { value: false }
  const calls = { withdrawn: [], notified: [], proposed: [] }
  let ctx = null
  // Like the real graph: it says which roots the imported memories point at, and nothing while it is down
  const rootsInUse = async (roots) => {
    if (!graphUp.value) throw new Error('Neo4j is not connected')
    return new Set(roots.filter((root) => imported.some((m) => m.root === root)))
  }
  ctx = setup(t, { settings, peers, mirror: { applyMirrored: (cid, options) => ctx.importer.applyMirrored(cid, options), rootsInUse } })
  const features = { isEnabled: () => true }
  ctx.importer = createRecordImporter({
    store: ctx.store,
    ipfs: {},
    records: createRecordService({ store: ctx.store, wallet: { author: () => null }, ipfs: {}, graph: {}, features }),
    inbox: {
      list: async () => ({ items: pendingItems }),
      propose: async (list) => {
        calls.proposed.push(...list)
        return { held: list.map((_, i) => ({ id: `inbox_${calls.proposed.length}_${i}` })), skipped: [] }
      }
    },
    graph: {
      isAvailable: async () => graphUp.value,
      memoriesByRoot: async (root) => imported.filter((m) => m.root === root).map(({ root: _root, ...m }) => ({ withdrawnAt: null, keptAt: null, ...m })),
      markWithdrawn: async (root, at) => { calls.withdrawn.push([root, at]) }
    },
    notify: async (n) => { calls.notified.push(n) },
    features,
    isBlocked: (author) => ctx.mirror.isBlocked(author)
  })
  return { ctx, graphUp, calls }
}

test('a correction pending while Neo4j was down is not applied once its author is blocked', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Imported earlier') })
  const a = make(alice, { kind: 'patch', root: p.cid, target: p.cid, prev: p.cid, memory: snapshot('Corrected') })
  const { ctx, graphUp, calls } = withImporter(t, { imported: [{ id: 'mem_p', root: p.cid, head: p.cid, text: 'Imported earlier' }] })
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.CID_IMPORT })
  ctx.serve('void-a', [head(alice, [p, a])])
  ctx.inIpfs([a])

  assert.equal((await ctx.mirror.runOnce()).stored, 1)
  assert.deepEqual(ctx.pendingCids(), [a.cid])

  await ctx.mirror.blockAuthor(alice.author)
  graphUp.value = true
  const up = await ctx.mirror.runOnce()
  assert.deepEqual(up.retried, { applied: 1, acted: 0 })
  assert.deepEqual(calls.proposed, [])
  assert.deepEqual(ctx.pendingCids(), [])
  await rejectsWith(ctx.importer.importByCid(a.cid), 409, /blocked/)
})

test('with Neo4j down only a correction or withdrawal of a held root that is not own is pended', async (t) => {
  // alice: p was imported earlier; r1 and r2 are later publish records and w withdraws p
  const p = make(alice, { kind: 'publish', memory: snapshot('Imported earlier') })
  const r1 = make(alice, { kind: 'publish', memory: snapshot('r1'), prev: p.cid })
  const r2 = make(alice, { kind: 'publish', memory: snapshot('r2'), prev: r1.cid })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: r2.cid, note: 'Wrong.' })
  // bob: o is this server's own record; a patch and a note of it come back from a peer
  const o = make(bob, { kind: 'publish', memory: snapshot('own') })
  const ao = make(bob, { kind: 'patch', root: o.cid, target: o.cid, prev: o.cid, memory: snapshot('own, corrected') })
  const n = make(bob, { kind: 'annotate', root: o.cid, target: o.cid, prev: ao.cid, note: 'A note.' })
  const { ctx } = withImporter(t, { imported: [{ id: 'mem_p', root: p.cid, head: p.cid, text: 'Imported earlier' }] })
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.CID_IMPORT })
  await ctx.store.add({ cid: o.cid, bytes: o.bytes, origin: ORIGIN.OWN })
  ctx.serve('void-a', [head(alice, [r1, r2, w]), head(bob, [ao, n])])
  ctx.inIpfs([r1, r2, w, ao, n])

  assert.equal((await ctx.mirror.runOnce()).stored, 5)
  assert.deepEqual(ctx.pendingCids(), [w.cid])
})

test('an aborted run applies nothing it stored; its corrections and withdrawals are pended for the next run', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('p') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid })
  const q = make(alice, { kind: 'publish', memory: snapshot('q'), prev: w.cid })
  const controller = new AbortController()
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, [p, w, q])])
  ctx.inIpfs([p, w, q])
  ctx.behaviour.onPin = (cid) => { if (cid === w.cid) controller.abort() }

  const result = await ctx.mirror.runOnce({ signal: controller.signal })
  assert.equal(result.stored, 2)
  assert.deepEqual(ctx.calls.applied, [])
  assert.deepEqual(ctx.pendingCids(), [w.cid])

  ctx.behaviour.onPin = null
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, [w.cid, p.cid])
  assert.deepEqual(ctx.pendingCids(), [])
})

test('pending records are applied when mirroring is off or the IPFS feature is off', async (t) => {
  const records = chain(alice, 2)
  const ctx = setup(t)
  for (const r of records) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })

  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, pendingApply: [records[0].cid] }))
  const off = await ctx.mirror.runOnce()
  assert.deepEqual(off.retried, { applied: 1, acted: 0 })
  assert.deepEqual(ctx.calls.applied, [records[0].cid])
  assert.deepEqual(ctx.pendingCids(), [])

  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: [records[1].cid] }))
  ctx.behaviour.featuresOff.add('ipfs')
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, [records[0].cid, records[1].cid])
  assert.deepEqual(ctx.pendingCids(), [])
  assert.deepEqual(ctx.calls.fetch, [])
})

test('autoPropose off: a mirrored publish is only stored; on: a new one from a trusted peer is proposed, an older one is not', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Mirrored') })
  const a = make(alice, { kind: 'patch', root: p.cid, target: p.cid, prev: p.cid, memory: snapshot('Mirrored, corrected') })
  const { ctx, graphUp, calls } = withImporter(t)
  graphUp.value = true
  ctx.serve('void-a', [head(alice, [p])])
  ctx.inIpfs([p, a])
  assert.equal((await ctx.mirror.runOnce()).stored, 1)
  assert.deepEqual(calls.proposed, [])

  // Turned on, a new record is proposed; the one already held is not proposed again
  await ctx.mirror.updateSettings({ autoPropose: true })
  const q = make(bob, { kind: 'publish', memory: snapshot('Bob\'s') })
  ctx.serve('void-a', [head(alice, [p, a]), head(bob, [q])])
  ctx.inIpfs([q])
  const [run] = (await ctx.mirror.runOnce()).peers
  assert.equal(run.stored, 2)
  assert.equal(run.acted, 1)
  assert.deepEqual(calls.proposed.map((item) => [item.kind, item.source.cid, item.source.author]), [['record', q.cid, bob.author]])
  assert.deepEqual(ctx.pendingCids(), [])
})

test('autoPropose proposes nothing from a verified peer, and a publish and its patch stored together are proposed once', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Two versions') })
  const a = make(alice, { kind: 'patch', root: p.cid, target: p.cid, prev: p.cid, memory: snapshot('Two versions, corrected') })
  const { ctx, graphUp, calls } = withImporter(t, { settings: { mode: 'verified', autoPropose: true }, peers: [peer('void-v', 'verified'), peer('void-t')] })
  graphUp.value = true
  ctx.serve('void-v', [head(alice, [p, a])])
  ctx.serve('void-t', [head(alice, [p, a])])
  ctx.inIpfs([p, a])
  const [v, tr] = (await ctx.mirror.runOnce()).peers
  assert.equal(v.stored, 2)
  assert.equal(tr.stored, 0, 'already held from the verified peer')
  assert.deepEqual(calls.proposed, [])

  const fresh = withImporter(t, { settings: { autoPropose: true } })
  fresh.graphUp.value = true
  fresh.ctx.serve('void-a', [head(alice, [p, a])])
  fresh.ctx.inIpfs([p, a])
  await fresh.ctx.mirror.runOnce()
  // Applied oldest first: the publish proposes the current version (the patch's), the patch then finds it waiting
  assert.deepEqual(fresh.calls.proposed.map((item) => [item.source.cid, item.proposed.text]), [[a.cid, 'Two versions, corrected']])
})

test('a publish to propose waits for Neo4j on the retry list, and is dropped once autoPropose is off or its peer is not trusted', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Waits') })
  const q = make(bob, { kind: 'publish', memory: snapshot('Dropped') })
  const peers = [peer('void-a')]
  const { ctx, graphUp, calls } = withImporter(t, { settings: { autoPropose: true }, peers })
  ctx.serve('void-a', [head(alice, [p]), head(bob, [q])])
  ctx.inIpfs([p, q])
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().pendingApply.map((e) => [e.cid, e.from, e.attempts]), [[p.cid, 'void-a', 0], [q.cid, 'void-a', 0]])

  graphUp.value = true
  await ctx.mirror.runOnce()
  assert.deepEqual(calls.proposed.map((item) => item.source.cid).sort(), [p.cid, q.cid].sort())
  assert.deepEqual(ctx.pendingCids(), [])

  // Pending again; the peer is now only verified: dropped without being proposed
  fs.writeFileSync(ctx.file, JSON.stringify({ ...ctx.state(), pendingApply: [{ cid: p.cid, from: 'void-a', since: '2026-12-13T00:00:00.000Z', attempts: 0 }] }))
  peers[0].trustLevel = 'verified'
  calls.proposed.length = 0
  ctx.calls.applied.length = 0
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.applied, [])
  assert.deepEqual(ctx.pendingCids(), [])
})

test('over 1000 pending, proposals are dropped before corrections and withdrawals', async (t) => {
  const records = chain(alice, 3)
  const ctx = setup(t)
  await ctx.store.add({ cid: records[0].cid, bytes: records[0].bytes, origin: 'peer:void-a' })
  const entry = (cid, from) => ({ cid, since: '2026-12-13T00:00:00.000Z', attempts: 0, ...(from && { from }) })
  const proposals = Array.from({ length: 10 }, (_, i) => entry(cidOf(Buffer.from(`proposal ${i}`)), 'void-a'))
  const fixes = Array.from({ length: 989 }, (_, i) => entry(cidOf(Buffer.from(`fix ${i}`))))
  // The held first entry answers retry, so the rest are not looked at; the run stores two more that wait too
  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: [entry(records[0].cid), ...proposals, ...fixes] }))
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  await ctx.mirror.runOnce()
  const pending = ctx.state().pendingApply
  assert.equal(pending.length, 1000)
  assert.deepEqual(pending.filter((e) => e.from).map((e) => e.cid), proposals.slice(2).map((e) => e.cid), 'the two oldest proposals made room')
  assert.deepEqual(pending.slice(-2).map((e) => e.cid), [records[1].cid, records[2].cid])
})

test('a pending correction refused every time is given up after 10 failed applies, named in the log; Neo4j down does not count', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t)
  for (const r of records) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  const entry = { cid: records[0].cid, kind: 'patch', since: '2026-01-01T00:00:00.000Z', attempts: 8 }
  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, pendingApply: [entry] }))

  // Waiting for Neo4j, however long, counts nothing
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().pendingApply, [entry])

  ctx.behaviour.apply = async () => { throw Object.assign(new Error('another version waits'), { status: 409 }) }
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().pendingApply, [{ ...entry, attempts: 9 }])
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().pendingApply, [])
  assert.ok(ctx.logLines().some((line) => line.includes(`given up after 10 failed applies: ${records[0].cid}`)))
})

test('a pending withdrawal is never given up, nor pushed out by a full list; one per record is kept', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('p') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid })
  const w2 = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: w.cid, note: 'again' })
  const ctx = setup(t)
  for (const r of [w, w2]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, pendingApply: [{ cid: w.cid, kind: 'invalidate', root: p.cid, since: '2026-01-01T00:00:00.000Z', attempts: 50 }] }))
  ctx.behaviour.apply = async () => { throw new Error('notifications down') }
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().pendingApply.map((e) => [e.cid, e.attempts]), [[w.cid, 51]])

  // A second withdrawal of the same record is not queued beside it
  const corrections = Array.from({ length: 999 }, (_, i) => ({ cid: cidOf(Buffer.from(`fix ${i}`)), kind: 'patch', since: '2026-12-13T00:00:00.000Z', attempts: 0 }))
  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, pendingApply: [ctx.state().pendingApply[0], ...corrections] }))
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  const records = chain(bob, 2)
  ctx.serve('void-a', [head(bob, records)])
  ctx.inIpfs(records)
  await ctx.mirror.updateSettings({ mode: 'trusted' })
  await ctx.mirror.runOnce()
  const pending = ctx.state().pendingApply
  assert.equal(pending.length, 1000)
  assert.equal(pending[0].cid, w.cid, 'the withdrawal stays at the front')
  assert.equal(pending.filter((e) => e.kind === 'invalidate').length, 1)
  assert.ok(ctx.logLines().some((line) => line.includes(`2 records dropped from the retry list (at most 1000): ${corrections[0].cid}, ${corrections[1].cid}`)))
})

test('pending entries saved without a kind get it from the store, so a withdrawal among them is kept', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('p') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid })
  const ctx = setup(t, { settings: { mode: 'off' } })
  await ctx.store.add({ cid: w.cid, bytes: w.bytes, origin: 'peer:void-a' })
  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, pendingApply: [w.cid] }))
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'ignored', retry: true })
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.state().pendingApply, [{ cid: w.cid, since: '2026-12-13T12:00:00.000Z', attempts: 0, kind: 'invalidate', root: p.cid }])
})

test('at most 20 publish records per peer are proposed in a run; the rest wait on the list for later runs', async (t) => {
  const records = chain(alice, 25)
  const ctx = setup(t, { settings: { autoPropose: true } })
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  ctx.behaviour.apply = async (cid, options) => ({ cid, outcome: options?.propose ? 'held' : 'ignored' })
  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.stored, 25)
  assert.equal(a.acted, 20)
  assert.deepEqual(ctx.state().pendingApply.map((e) => [e.cid, e.from, e.kind]), records.slice(20).map((r) => [r.cid, 'void-a', 'publish']))

  ctx.calls.applied.length = 0
  const next = await ctx.mirror.runOnce()
  assert.deepEqual(next.retried, { applied: 5, acted: 5 })
  assert.deepEqual(ctx.pendingCids(), [])
})

test('a pending list saved as bare CIDs still reads, each starting its age now', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t)
  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: [records[0].cid, { cid: 'nope' }, { cid: records[0].cid, attempts: 3 }] }))
  await ctx.mirror.updateSettings({ mode: 'off' })
  assert.deepEqual(ctx.state().pendingApply, [{ cid: records[0].cid, since: '2026-12-13T12:00:00.000Z', attempts: 0 }])
})

test('unblocking an author queues their mirrored corrections and withdrawals, one per record, and the next run applies them', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Imported earlier') })
  const a1 = make(alice, { kind: 'patch', root: p.cid, target: p.cid, prev: p.cid, memory: snapshot('Corrected once') })
  const a2 = make(alice, { kind: 'patch', root: p.cid, target: a1.cid, prev: a1.cid, memory: snapshot('Corrected twice') })
  const q = make(alice, { kind: 'publish', memory: snapshot('Also imported'), prev: a2.cid })
  const w = make(alice, { kind: 'invalidate', root: q.cid, target: q.cid, prev: q.cid })
  const aq = make(alice, { kind: 'patch', root: q.cid, target: q.cid, prev: w.cid, memory: snapshot('After the withdrawal') })
  const { ctx, graphUp, calls } = withImporter(t, {
    imported: [{ id: 'mem_p', root: p.cid, head: p.cid, text: 'Imported earlier' }, { id: 'mem_q', root: q.cid, head: q.cid, text: 'Also imported' }]
  })
  for (const r of [p, q]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: ORIGIN.CID_IMPORT })
  // The latest correction arrives first: the record's current version, not the arrival order, decides what is queued
  for (const r of [a2, a1, w, aq]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  graphUp.value = true
  await ctx.mirror.blockAuthor(alice.author)
  // While blocked, a retry of the withdrawal is ignored and leaves the list
  fs.writeFileSync(ctx.file, JSON.stringify({ ...ctx.state(), settings: { mode: 'off' }, pendingApply: [w.cid] }))
  await ctx.mirror.runOnce()
  assert.deepEqual(calls.withdrawn, [])
  assert.deepEqual(ctx.pendingCids(), [])

  await ctx.mirror.unblockAuthor(alice.author)
  // The latest correction of p, and the withdrawal of q (not its later patch)
  assert.deepEqual(ctx.pendingCids(), [a2.cid, w.cid])
  await ctx.mirror.runOnce()
  assert.deepEqual(calls.withdrawn.map(([root]) => root), [q.cid])
  assert.deepEqual(calls.proposed.map((item) => [item.source.cid, item.source.memoryId]), [[a2.cid, 'mem_p']])
  assert.deepEqual(ctx.pendingCids(), [])

  // Unblocking an author who is not blocked queues nothing
  await ctx.mirror.unblockAuthor(alice.author)
  assert.deepEqual(ctx.pendingCids(), [])
})

test('records stored by a run that stopped before saving its result are queued by the next run', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('p') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid })
  const earlier = make(bob, { kind: 'invalidate', root: p.cid, target: p.cid, prev: null })
  const clock = { now: new Date('2026-12-13T10:00:00.000Z') }
  const ctx = setup(t, { settings: { mode: 'off' }, storeNow: () => clock.now, mirror: { rootsInUse: async (roots) => new Set(roots) } })
  await ctx.store.add({ cid: earlier.cid, bytes: earlier.bytes, origin: 'peer:void-a' })
  // The crash: the run's mark is saved, then p and w are stored, and nothing else is written
  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, peers: { 'void-a': { lastRun: null, resume: {}, running: '2026-12-13T11:00:00.000Z' } } }))
  clock.now = new Date('2026-12-13T11:30:00.000Z')
  for (const r of [p, w]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  ctx.behaviour.apply = async (cid) => ({ cid, outcome: 'withdrawn' })

  const result = await ctx.mirror.runOnce()
  // Only the withdrawal stored after the mark is applied (a publish cannot act; the other predates the run)
  assert.deepEqual(ctx.calls.applied, [w.cid])
  assert.deepEqual(result.retried, { applied: 1, acted: 1 })
  assert.equal(Object.hasOwn(ctx.state().peers['void-a'], 'running'), false)
  assert.ok(ctx.logLines().some((line) => /void-a: the last run stopped before it finished; 1 stored records queued/.test(line)))
})

test('a run marks the peer running until its result is saved', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  let mark = null
  ctx.behaviour.onPin = () => { mark = ctx.state().peers['void-a'].running }
  await ctx.mirror.runOnce()
  assert.equal(mark, '2026-12-13T12:00:00.000Z')
  assert.equal(Object.hasOwn(ctx.state().peers['void-a'], 'running'), false)
})

test('a store write that fails after the pin removes the pin and logs the cause; an IPFS failure logs its cause', async (t) => {
  const records = chain(alice, 1)
  const ctx = setup(t)
  ctx.serve('void-a', [head(alice, records)], records)
  ctx.inIpfs(records)
  ctx.store.add = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }
  const [a] = (await ctx.mirror.runOnce()).peers
  assert.equal(a.error, `Could not store ${records[0].cid}`)
  assert.deepEqual(ctx.calls.pin, [records[0].cid])
  assert.deepEqual(ctx.calls.unpin, [records[0].cid])
  assert.ok(ctx.logLines().some((line) => line.includes(`Could not store ${records[0].cid} (ENOSPC)`)))

  // From the route: the add pinned it, so it is unpinned too; the IPFS fetch failure is logged with its cause
  ctx.ipfsBlocks.clear()
  ctx.calls.unpin.length = 0
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.add, [records[0].cid])
  assert.deepEqual(ctx.calls.unpin, [records[0].cid])
  assert.ok(ctx.logLines().some((line) => line.includes(`IPFS could not fetch ${records[0].cid} (IPFS API timeout)`)))

  // A pin that was there before this run (another feature's) is never taken back
  ctx.calls.unpin.length = 0
  ctx.behaviour.pinnedBefore.add(records[0].cid)
  ctx.inIpfs(records)
  await ctx.mirror.runOnce()
  assert.deepEqual(ctx.calls.unpin, [])
  ctx.behaviour.pinnedBefore.clear()

  ctx.behaviour.pinError = Object.assign(new Error('pin refused'), { code: 'EPIN' })
  ctx.inIpfs(records)
  await ctx.mirror.runOnce()
  assert.ok(ctx.logLines().some((line) => line.includes(`Could not pin ${records[0].cid} (EPIN)`)))
})

test('saved state of a removed peer is pruned; a blocked peer still in the list keeps its state', async (t) => {
  const ctx = setup(t, { peers: [peer('void-a'), peer('void-x', 'blocked')] })
  const kept = { lastRun: '2026-12-01T00:00:00.000Z', result: 'ok', stored: 1, error: null, resume: {} }
  fs.writeFileSync(ctx.file, JSON.stringify({ peers: { 'void-a': kept, 'void-x': kept, 'void-gone': kept } }))
  ctx.serve('void-a', [])
  await ctx.mirror.runOnce()
  assert.deepEqual(Object.keys(ctx.state().peers).sort(), ['void-a', 'void-x'])
  assert.deepEqual(ctx.state().peers['void-x'], kept)
})

test('authors() reads the store once, not once per author', async (t) => {
  const ctx = setup(t)
  for (const r of [...chain(alice, 2), ...chain(bob, 1)]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  const list = t.mock.method(ctx.store, 'list')
  const usage = t.mock.method(ctx.store, 'usage')
  const byAuthor = t.mock.method(ctx.store, 'usageByAuthor')
  assert.equal((await ctx.mirror.authors({ limit: 200 })).length, 2)
  assert.equal(byAuthor.mock.callCount(), 1)
  assert.equal(list.mock.callCount() + usage.mock.callCount(), 0)
})

test('each stored record is offered to be claimed as own, after it is stored; a claim that fails stores it anyway', async (t) => {
  const records = chain(alice, 2)
  const claimed = []
  const ctx = setup(t, { mirror: { claimOwn: async (cid) => { claimed.push([cid, await ctxStore().has(cid)]) } } })
  const ctxStore = () => ctx.store
  ctx.serve('void-a', [head(alice, records)])
  ctx.inIpfs(records)
  assert.equal((await ctx.mirror.runOnce()).stored, 2)
  assert.deepEqual(claimed.sort(), ctx.cids(records).map((cid) => [cid, true]).sort())

  const more = chain(bob, 1)
  const failing = setup(t, { mirror: { claimOwn: async () => { throw new Error('wallet file unreadable') } } })
  failing.serve('void-a', [head(bob, more)])
  failing.inIpfs(more)
  assert.equal((await failing.mirror.runOnce()).stored, 1)
  assert.deepEqual(await held(failing.store, more), [true])
})

test('with the graph up, unblocking queues no correction or withdrawal of a root no memory points at', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Never imported') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid })
  const { ctx, graphUp } = withImporter(t, { imported: [] })
  for (const r of [p, w]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  await ctx.mirror.blockAuthor(alice.author)
  graphUp.value = true
  await ctx.mirror.unblockAuthor(alice.author)
  assert.deepEqual(ctx.pendingCids(), [])
  // While the graph is down it cannot say, so the withdrawal is queued
  await ctx.mirror.blockAuthor(alice.author)
  graphUp.value = false
  await ctx.mirror.unblockAuthor(alice.author)
  assert.deepEqual(ctx.pendingCids(), [w.cid])
})

test('during an outage a full retry list pushes out withdrawals of roots no memory pointed at, never of one that did, and reconciles them once the graph is back', async (t) => {
  const graphUp = { value: false }
  const inUse = new Set()
  const ctx = setup(t, { mirror: { rootsInUse: async (roots) => {
    if (!graphUp.value) throw new Error('Neo4j is not connected')
    return new Set(roots.filter((root) => inUse.has(root)))
  } } })
  const k = make(alice, { kind: 'publish', memory: snapshot('Imported, known') })
  const wKeep = make(alice, { kind: 'invalidate', root: k.cid, target: k.cid, prev: k.cid })
  const r = make(alice, { kind: 'publish', memory: snapshot('Imported just before the outage'), prev: wKeep.cid })
  const wLate = make(alice, { kind: 'invalidate', root: r.cid, target: r.cid, prev: r.cid })
  for (const rec of [k, wKeep, r, wLate]) await ctx.store.add({ cid: rec.cid, bytes: rec.bytes, origin: 'peer:void-a' })
  const entry = (cid, root) => ({ cid, since: '2026-12-13T00:00:00.000Z', attempts: 0, kind: 'invalidate', root })
  const fakes = Array.from({ length: 998 }, (_, i) => entry(cidOf(Buffer.from(`withdrawal ${i}`)), cidOf(Buffer.from(`root ${i}`))))
  // memoryRoots was saved before r's memory was made
  fs.writeFileSync(ctx.file, JSON.stringify({ pendingApply: [entry(wKeep.cid, k.cid), entry(wLate.cid, r.cid), ...fakes], memoryRoots: [k.cid] }))
  const q1 = make(bob, { kind: 'publish', memory: snapshot('q1') })
  const wq1 = make(bob, { kind: 'invalidate', root: q1.cid, target: q1.cid, prev: q1.cid })
  const q2 = make(bob, { kind: 'publish', memory: snapshot('q2'), prev: wq1.cid })
  const wq2 = make(bob, { kind: 'invalidate', root: q2.cid, target: q2.cid, prev: q2.cid })
  ctx.serve('void-a', [head(bob, [q1, wq1, q2, wq2])])
  ctx.inIpfs([q1, wq1, q2, wq2])
  ctx.behaviour.apply = async (cid) => (graphUp.value
    ? { cid, outcome: cid === wKeep.cid || cid === wLate.cid ? 'withdrawn' : 'ignored' }
    : { cid, outcome: 'ignored', retry: true })

  await ctx.mirror.runOnce()
  const pending = ctx.state().pendingApply.map((e) => e.cid)
  assert.equal(pending.length, 1000)
  assert.ok(pending.includes(wKeep.cid), 'a withdrawal of a root a memory points at is never pushed out')
  assert.ok(!pending.includes(wLate.cid) && !pending.includes(fakes[0].cid), 'the oldest of the others are')
  assert.ok(pending.includes(wq1.cid) && pending.includes(wq2.cid))
  assert.equal(ctx.state().reconcileWithdrawals, true)

  // The graph is back: r's memory exists, so its withdrawal is queued again and applied
  inUse.add(k.cid)
  inUse.add(r.cid)
  graphUp.value = true
  ctx.calls.applied.length = 0
  const result = await ctx.mirror.runOnce()
  assert.ok(ctx.calls.applied.includes(wLate.cid))
  assert.ok(ctx.calls.applied.includes(wKeep.cid))
  assert.equal(result.retried.acted, 2)
  assert.deepEqual(ctx.state().pendingApply, [])
  assert.equal(ctx.state().reconcileWithdrawals, false)
  assert.deepEqual(ctx.state().memoryRoots, [k.cid, r.cid].sort())
})

test('a run asks the graph only about roots with a held correction or withdrawal', async (t) => {
  const asked = []
  const ctx = setup(t, { settings: { mode: 'off' }, mirror: { rootsInUse: async (roots) => { asked.push(...roots); return new Set() } } })
  const p = make(alice, { kind: 'publish', memory: snapshot('p') })
  const q = make(alice, { kind: 'publish', memory: snapshot('q'), prev: p.cid })
  const w = make(alice, { kind: 'invalidate', root: q.cid, target: q.cid, prev: q.cid })
  for (const r of [p, q, w]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  await ctx.mirror.runOnce()
  assert.deepEqual(asked, [q.cid])
})

test('a withdrawal pushed out while the roots are refreshed keeps the reconcile mark for the next run', async (t) => {
  let unblocked = false
  let ctx = null
  ctx = setup(t, { settings: { mode: 'off' }, mirror: { rootsInUse: async (roots) => {
    // An unblock lands between the refresh's read and its write, and pushes a withdrawal out of a full list
    if (!unblocked) {
      unblocked = true
      await ctx.mirror.unblockAuthor(alice.author)
    }
    return new Set(roots)
  } } })
  const p = make(alice, { kind: 'publish', memory: snapshot('p') })
  const w = make(alice, { kind: 'invalidate', root: p.cid, target: p.cid, prev: p.cid })
  for (const r of [p, w]) await ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: 'peer:void-a' })
  const fakes = Array.from({ length: 1000 }, (_, i) => ({ cid: cidOf(Buffer.from(`withdrawal ${i}`)), since: '2026-12-13T00:00:00.000Z', attempts: 0, kind: 'invalidate', root: cidOf(Buffer.from(`root ${i}`)) }))
  fs.writeFileSync(ctx.file, JSON.stringify({ settings: { mode: 'off' }, blockedAuthors: [alice.author], pendingApply: fakes, reconcileWithdrawals: true }))
  await ctx.mirror.runOnce()
  assert.equal(ctx.state().reconcileWithdrawals, true)
})

test('burnToPropose: only a publish whose verified burn meets the minimum is proposed; the unburned one is only stored', async (t) => {
  const p = make(alice, { kind: 'publish', memory: snapshot('Burned') })
  const q = make(bob, { kind: 'publish', memory: snapshot('Not burned') })
  const asked = []
  const burnMeets = async (cid) => {
    asked.push(cid)
    return cid === p.cid
  }
  const ctx = setup(t, { settings: { autoPropose: true, burnToPropose: true }, mirror: { burnMeets } })
  ctx.serve('void-a', [head(alice, [p]), head(bob, [q])])
  ctx.inIpfs([p, q])
  const [run] = (await ctx.mirror.runOnce()).peers
  assert.equal(run.stored, 2)
  assert.deepEqual(asked.sort(), [p.cid, q.cid].sort())
  assert.deepEqual(ctx.calls.applied, [p.cid])
  assert.deepEqual(ctx.pendingCids(), [])
  assert.equal(await ctx.store.has(q.cid), true)

  // Off (the default), every publish from a trusted peer is proposed and no burn is asked for
  const off = setup(t, { settings: { autoPropose: true }, mirror: { burnMeets } })
  off.serve('void-a', [head(alice, [p]), head(bob, [q])])
  off.inIpfs([p, q])
  asked.length = 0
  await off.mirror.runOnce()
  assert.deepEqual(off.calls.applied.sort(), [p.cid, q.cid].sort())
  assert.deepEqual(asked, [])
})
