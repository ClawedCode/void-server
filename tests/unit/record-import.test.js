// Record import: fetch a record and what it depends on from a fake IPFS, verify, then pin and store.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildRecord, cidOf } = require('../../server/services/federation/records/record-format')
const { createRecordStore, ORIGIN, peerOrigin } = require('../../server/services/federation/records/record-store')
const { createRecordImporter, pointApproved, checkApprovable } = require('../../server/services/federation/records/record-import')
const { createRecordService } = require('../../server/services/federation/records/record-service')
const { createMemoryInbox } = require('../../server/services/memory-inbox')

const keys = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 3))
const author = bs58.encode(keys.publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys.secretKey))
const snapshot = (text) => ({ text, context: '', category: 'emergence', tags: ['a'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
let tick = 0
const make = (fields) => buildRecord({ author, createdAt: new Date(Date.UTC(2026, 11, 11, 0, 0, tick++)).toISOString(), prev: null, root: null, target: null, memory: null, note: null, ...fields }, sign)
const publish = (text = 'one') => make({ kind: 'publish', memory: snapshot(text) })
const patch = (root, target, text) => make({ kind: 'patch', root, target, prev: target, memory: snapshot(text) })
const otherKeys = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 5))
const otherAuthor = bs58.encode(otherKeys.publicKey)
const signOther = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), otherKeys.secretKey))
const makeOther = (fields) => buildRecord({ author: otherAuthor, createdAt: new Date(Date.UTC(2026, 11, 11, 0, 0, tick++)).toISOString(), prev: null, root: null, target: null, memory: null, note: null, ...fields }, signOther)
const invalidate = (root, note = null) => make({ kind: 'invalidate', root, target: root, note })

function setup(records = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-import-'))
  const store = createRecordStore({ dir })
  const blocks = new Map(records.map((r) => [r.cid, r.bytes]))
  const calls = { get: [], pin: [], unpin: [] }
  const behaviour = { getError: null }
  const pins = new Set() // what the node has pinned
  const ipfs = {
    getBlock: async (cid) => {
      calls.get.push(cid)
      if (behaviour.getError) throw behaviour.getError
      if (!blocks.has(cid)) throw new Error('not found')
      return blocks.get(cid)
    },
    pinCid: async (cid) => {
      calls.pin.push(cid)
      pins.add(cid)
    },
    unpin: async (cid) => {
      calls.unpin.push(cid)
      pins.delete(cid)
    },
    pinnedCids: async () => [...pins]
  }
  const importer = createRecordImporter({ store, ipfs })
  return { dir, store, blocks, calls, behaviour, importer, ipfs, pins }
}

const cleanup = (ctx) => fs.rmSync(ctx.dir, { recursive: true, force: true })
const rejectsWith = (promise, status, message) => assert.rejects(promise, (e) => e.status === status && (message === undefined || e.message === message))

test('a publish imports', async (t) => {
  const p = publish()
  const ctx = setup([p])
  t.after(() => cleanup(ctx))
  const result = await ctx.importer.fetchWithDependencies(p.cid)
  assert.deepEqual(result.added, [p.cid])
  assert.equal(result.root, p.cid)
  assert.equal(result.cid, p.cid)
  assert.equal(result.record.kind, 'publish')
  assert.equal((await ctx.store.get(p.cid)).origin, ORIGIN.CID_IMPORT)
  assert.deepEqual(ctx.calls.pin, [p.cid])
})

test('a patch imports with its root and target, dependencies first', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const b = patch(p.cid, a.cid, 'three')
  const ctx = setup([p, a, b])
  t.after(() => cleanup(ctx))
  const result = await ctx.importer.fetchWithDependencies(b.cid)
  assert.equal(result.root, p.cid)
  assert.deepEqual(result.added, [p.cid, a.cid, b.cid])
  assert.deepEqual(ctx.calls.pin, [p.cid, a.cid, b.cid])
  for (const r of [p, a, b]) assert.equal(await ctx.store.has(r.cid), true)
})

test('importing again fetches nothing and adds nothing', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const ctx = setup([p, a])
  t.after(() => cleanup(ctx))
  await ctx.importer.fetchWithDependencies(a.cid)
  ctx.calls.get.length = 0
  ctx.calls.pin.length = 0
  const result = await ctx.importer.fetchWithDependencies(a.cid)
  assert.deepEqual(result.added, [])
  assert.equal(result.root, p.cid)
  assert.deepEqual(ctx.calls.get, [])
  assert.deepEqual(ctx.calls.pin, [])
})

test('a held patch still has its missing dependencies fetched', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const ctx = setup([p, a])
  t.after(() => cleanup(ctx))
  await ctx.store.add({ cid: a.cid, bytes: a.bytes, origin: ORIGIN.CID_IMPORT })
  const result = await ctx.importer.fetchWithDependencies(a.cid)
  assert.deepEqual(result.added, [p.cid])
  assert.deepEqual(ctx.calls.get, [p.cid])
})

test('bytes that are not a record are 400 and nothing is stored or pinned', async (t) => {
  const junk = Buffer.from('hello')
  const cid = cidOf(junk)
  const ctx = setup()
  ctx.blocks.set(cid, junk)
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(cid), 400, `Not a valid record: ${cid}`)
  assert.equal(await ctx.store.has(cid), false)
  assert.deepEqual(ctx.calls.pin, [])
})

test('a block over the cap is 400, any other fetch failure is 502, nothing stored', async (t) => {
  const p = publish()
  const ctx = setup([p])
  t.after(() => cleanup(ctx))
  ctx.behaviour.getError = Object.assign(new Error('big'), { code: 'TOO_LARGE' })
  await rejectsWith(ctx.importer.fetchWithDependencies(p.cid), 400)
  ctx.behaviour.getError = new Error('timeout')
  await rejectsWith(ctx.importer.fetchWithDependencies(p.cid), 502, `Could not fetch ${p.cid} from IPFS`)
  assert.equal(await ctx.store.has(p.cid), false)
  assert.deepEqual(ctx.calls.pin, [])
})

test('a patch whose target block is missing is 502 and the patch is not stored', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const b = patch(p.cid, a.cid, 'three')
  const ctx = setup([p, b])
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(b.cid), 502, `Could not fetch ${a.cid} from IPFS`)
  assert.equal(await ctx.store.has(b.cid), false)
  assert.equal(await ctx.store.has(p.cid), false)
  assert.deepEqual(ctx.calls.pin, [])
})

test('a CID that is not a record CID is 400 with no fetch', async (t) => {
  const ctx = setup()
  t.after(() => cleanup(ctx))
  for (const bad of ['QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', 'not-a-cid']) {
    await rejectsWith(ctx.importer.fetchWithDependencies(bad), 400, 'Not a record CID')
  }
  assert.deepEqual(ctx.calls.get, [])
})

test('a chain of 51 patches is 400 and nothing is stored', async (t) => {
  const p = publish()
  const all = [p]
  for (let i = 0; i < 51; i++) all.push(patch(p.cid, all[all.length - 1].cid, `v${i}`))
  const ctx = setup(all)
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(all[all.length - 1].cid), 400, 'This record depends on too many others')
  assert.deepEqual(await ctx.store.list(), [])
  assert.deepEqual(ctx.calls.pin, [])
})

test('an annotate whose root is a patch is 400', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const n = make({ kind: 'annotate', root: a.cid, target: a.cid, note: 'hi' })
  const ctx = setup([p, a, n])
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(n.cid), 400)
  assert.deepEqual(await ctx.store.list(), [])
})

test('a target that belongs to another root is 400', async (t) => {
  const p = publish('one')
  const q = publish('other')
  const a = patch(q.cid, q.cid, 'two')
  const bad = patch(p.cid, a.cid, 'three')
  const ctx = setup([p, q, a, bad])
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(bad.cid), 400)
  assert.deepEqual(await ctx.store.list(), [])
})

test('a pin failure is 502', async (t) => {
  const p = publish()
  const ctx = setup([p])
  t.after(() => cleanup(ctx))
  ctx.ipfs.pinCid = async () => { throw new Error('down') }
  await rejectsWith(ctx.importer.fetchWithDependencies(p.cid), 502)
  assert.equal(await ctx.store.has(p.cid), false)
})

// The importer wired as importByCid uses it: a real store, record service and inbox (in a temp dir), with a fake
// graph and notify recording their calls
function setupImport(t, records = [], { isBlocked, wallet = null } = {}) {
  const ctx = setup(records)
  t.after(() => cleanup(ctx))
  const features = { isEnabled: () => true }
  const pointers = new Map()
  const records_ = createRecordService({ store: ctx.store, wallet: { author: () => wallet, holds: (a) => a === wallet }, ipfs: {}, graph: { setRecordPointers: async (id, p) => { pointers.set(id, p) } }, features })
  const proposals = []
  const written = { created: [], updated: [] }
  // Approving writes through these fakes; the record kind's check and hook are the real ones
  const inbox = createMemoryInbox({
    file: path.join(ctx.dir, 'inbox.json'),
    createMemory: async (data) => { written.created.push(data); return { id: `mem_${written.created.length}`, ...data } },
    updateMemory: async (id, data) => { written.updated.push([id, data]); return { id, ...data } },
    memoryExists: async (id) => imported.some((m) => m.id === id),
    isAvailable: async () => true,
    beforeApprove: { record: (item) => checkApprovable(records_, graph)(item) },
    afterCreate: { record: pointApproved(records_) }
  })
  const recording = { ...inbox, propose: async (list) => { proposals.push(...list); return inbox.propose(list) } }
  const imported = [] // { id, root, head, text, context, category, tags, importance, withdrawnAt, keptAt }
  const owned = [] // the owner's memories that point at a record: { id, root, withdrawnAt }
  const calls = { withdrawn: [], notified: [] }
  const graph = {
    isAvailable: async () => true,
    memoriesByRoot: async (root) => imported.filter((m) => m.root === root).map(({ root: _root, ...m }) => ({ withdrawnAt: null, keptAt: null, ...m })),
    ownMemoriesByRoot: async (root) => owned.filter((m) => m.root === root).map(({ id, withdrawnAt = null }) => ({ id, withdrawnAt })),
    markWithdrawn: async (root, at) => {
      calls.withdrawn.push([root, at])
      for (const m of [...imported, ...owned]) if (m.root === root) m.withdrawnAt = at
    }
  }
  const notify = async (n) => { calls.notified.push(n) }
  const clock = { now: new Date('2026-12-12T00:00:00.000Z') }
  const importer = createRecordImporter({ store: ctx.store, ipfs: ctx.ipfs, records: records_, inbox: recording, graph, notify, features, now: () => clock.now, isBlocked })
  return { ...ctx, importer, inbox, recording, proposals, imported, owned, written, pointers, graph, clock, records: records_, calls: { ...ctx.calls, ...calls }, features }
}

const short = (who) => `${who.slice(0, 8)}…`

test('a publish is held for review as a record item, once', async (t) => {
  const p = publish('A published thought')
  const ctx = setupImport(t, [p])
  const out = await ctx.importer.importByCid(p.cid)
  assert.equal(out.outcome, 'held')
  assert.equal(out.kind, 'publish')
  assert.equal(out.root, p.cid)
  assert.match(out.inboxId, /^inbox_/)
  assert.equal(typeof out.message, 'string')
  assert.equal(ctx.proposals.length, 1)
  const [proposal] = ctx.proposals
  assert.equal(proposal.kind, 'record')
  assert.equal(proposal.reason, `Published record by ${short(author)}`)
  assert.deepEqual(proposal.source, { cid: p.cid, root: p.cid, author })
  assert.deepEqual(proposal.proposed, { ...snapshot('A published thought'), scope: 'shared' })
  const { items } = await ctx.inbox.list()
  assert.equal(items.length, 1)
  assert.equal(items[0].source.author, author)

  await rejectsWith(ctx.importer.importByCid(p.cid), 409, 'This record is already waiting in the memory inbox')
  assert.equal((await ctx.inbox.list()).items.length, 1)
})

test('a publish of a withdrawn lineage, or of a root already imported, is refused', async (t) => {
  const p = publish('Gone')
  const w = invalidate(p.cid, 'Mistake.')
  const ctx = setupImport(t, [p, w])
  await ctx.importer.importByCid(w.cid)
  await rejectsWith(ctx.importer.importByCid(p.cid), 409, 'This record was withdrawn by its author')

  const q = publish('Kept')
  const again = setupImport(t, [q])
  again.imported.push({ id: 'mem_q', root: q.cid, head: q.cid, text: 'Kept' })
  await assert.rejects(again.importer.importByCid(q.cid), (e) => e.status === 409 && /already imported/.test(e.message) && e.message.includes('mem_q'))
  assert.equal(ctx.proposals.length + again.proposals.length, 0)
})

test('a patch with no imported memory proposes the current version', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const ctx = setupImport(t, [p, a])
  const out = await ctx.importer.importByCid(a.cid)
  assert.equal(out.outcome, 'held')
  assert.equal(out.kind, 'patch')
  assert.equal(out.root, p.cid)
  assert.equal(ctx.proposals[0].proposed.text, 'Second wording')
  assert.deepEqual(ctx.proposals[0].source, { cid: a.cid, root: p.cid, author })
})

test('a patch of an imported memory is held as an edit; one already current is only stored', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const ctx = setupImport(t, [p, a])
  ctx.imported.push({ id: 'mem_imp', root: p.cid, head: p.cid, text: 'First wording, owner-edited', context: 'owner context', category: 'social', tags: ['mine'], importance: 0.9 })
  const out = await ctx.importer.importByCid(a.cid)
  assert.equal(out.outcome, 'edit-held')
  assert.equal(out.memoryId, 'mem_imp')
  assert.match(out.inboxId, /^inbox_/)
  const [proposal] = ctx.proposals
  assert.equal(proposal.kind, 'record')
  assert.equal(proposal.reason, `Correction by ${short(author)}`)
  assert.deepEqual(proposal.source, { cid: a.cid, root: p.cid, author, memoryId: 'mem_imp' })
  const previous = { text: 'First wording, owner-edited', context: 'owner context', category: 'social', tags: ['mine'], importance: 0.9 }
  assert.deepEqual(proposal.previous, previous)
  assert.equal(proposal.proposed.text, 'Second wording')
  const [item] = (await ctx.inbox.list()).items
  assert.deepEqual(item.previous, previous)
  assert.equal(item.source.memoryId, 'mem_imp')

  const current = setupImport(t, [p, a])
  current.imported.push({ id: 'mem_cur', root: p.cid, head: a.cid, text: 'Second wording' })
  const stored = await current.importer.importByCid(a.cid)
  assert.equal(stored.outcome, 'stored')
  assert.equal(current.proposals.length, 0)
})

test('a withdrawal of an imported memory marks it and notifies the owner once; without one it is only stored', async (t) => {
  const p = publish('To be withdrawn')
  const w = invalidate(p.cid, 'No longer true.')
  const ctx = setupImport(t, [p, w])
  ctx.imported.push({ id: 'mem_w', root: p.cid, head: p.cid, text: 'To be withdrawn' })
  const out = await ctx.importer.importByCid(w.cid)
  assert.equal(out.outcome, 'withdrawn')
  assert.equal(out.kind, 'invalidate')
  assert.equal(out.memoryId, 'mem_w')
  assert.deepEqual(ctx.calls.withdrawn, [[p.cid, w.record.createdAt]])
  assert.equal(ctx.calls.notified.length, 1)
  const [n] = ctx.calls.notified
  assert.equal(n.title, 'A record you imported was withdrawn')
  assert.equal(n.body, 'No longer true.')
  assert.equal(n.priority, 'normal')
  assert.equal(n.source, 'core:records')
  assert.equal(n.dedupKey, `record-withdrawn:${p.cid}`)
  assert.equal(n.link, '/memories')
  assert.equal(ctx.proposals.length, 0)

  const q = publish('Never imported')
  const wq = invalidate(q.cid)
  const none = setupImport(t, [q, wq])
  const stored = await none.importer.importByCid(wq.cid)
  assert.equal(stored.outcome, 'stored')
  assert.deepEqual(none.calls.withdrawn, [])
  assert.deepEqual(none.calls.notified, [])

  const r = publish('No reason')
  const wr = invalidate(r.cid)
  const noted = setupImport(t, [r, wr])
  noted.imported.push({ id: 'mem_r', root: r.cid, head: r.cid, text: 'No reason' })
  await noted.importer.importByCid(wr.cid)
  assert.equal(noted.calls.notified[0].body, 'No reason given')
})

test('a patch or a withdrawal by another key is not accepted: nothing proposed, nothing marked', async (t) => {
  const p = publish('Theirs')
  const fakePatch = makeOther({ kind: 'patch', root: p.cid, target: p.cid, memory: snapshot('Hijacked') })
  const fakeWithdrawal = makeOther({ kind: 'invalidate', root: p.cid, target: p.cid, note: 'Not mine to withdraw.' })
  const ctx = setupImport(t, [p, fakePatch, fakeWithdrawal])
  ctx.imported.push({ id: 'mem_p', root: p.cid, head: p.cid, text: 'Theirs' })
  for (const r of [fakePatch, fakeWithdrawal]) {
    await assert.rejects(ctx.importer.importByCid(r.cid), (e) => e.status === 400 && /not accepted in its history/.test(e.message) && /not by the author of the root/.test(e.message))
    assert.equal(await ctx.store.has(r.cid), true, 'the record stays stored')
  }
  assert.equal(ctx.proposals.length, 0)
  assert.deepEqual(ctx.calls.withdrawn, [])
  assert.deepEqual(ctx.calls.notified, [])
})

test('a note by another key is stored', async (t) => {
  const p = publish('Annotated')
  const n = makeOther({ kind: 'annotate', root: p.cid, target: p.cid, note: 'Context from a reader.' })
  const ctx = setupImport(t, [p, n])
  const out = await ctx.importer.importByCid(n.cid)
  assert.equal(out.outcome, 'stored')
  assert.equal(out.kind, 'annotate')
  assert.equal(out.root, p.cid)
  assert.equal(ctx.proposals.length, 0)
})

test('a record whose root this server published is refused while a memory of the owner points at it', async (t) => {
  const p = publish('Mine')
  const ctx = setupImport(t, [p])
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.OWN })
  ctx.owned.push({ id: 'mem_mine', root: p.cid })
  await rejectsWith(ctx.importer.importByCid(p.cid), 409, 'This is a record you published (memory mem_mine)')
  assert.equal(ctx.proposals.length, 0)
})

test('a record signed by this server\'s wallet on another machine is stored as own and approved as the owner\'s memory', async (t) => {
  const p = publish('Written on my laptop')
  const a = patch(p.cid, p.cid, 'Corrected on my laptop')
  const ctx = setupImport(t, [p, a], { wallet: author })
  const out = await ctx.importer.importByCid(a.cid)
  assert.equal(out.outcome, 'held')
  for (const r of [p, a]) assert.equal(await ctx.store.isOwn(r.cid), true, 'stored as own, so it can be patched here')
  const [proposal] = ctx.proposals
  assert.equal(proposal.reason, 'Your own published record')
  assert.deepEqual(proposal.source, { cid: a.cid, root: p.cid, author, own: true })
  assert.equal(proposal.proposed.text, 'Corrected on my laptop')

  const approved = await ctx.inbox.approve(out.inboxId)
  const [created] = ctx.written.created
  assert.equal(created.source, 'manual', 'an ordinary memory of the owner, not an imported one')
  assert.equal(ctx.pointers.get(approved.memory.id).root, p.cid)
  assert.equal(ctx.pointers.get(approved.memory.id).head, a.cid)
  ctx.owned.push({ id: approved.memory.id, root: p.cid })
  await rejectsWith(ctx.importer.importByCid(p.cid), 409, `This is a record you published (memory ${approved.memory.id})`)

  // Another author's record is still imported as before
  const q = makeOther({ kind: 'publish', memory: snapshot('Theirs') })
  const theirs = setupImport(t, [q], { wallet: author })
  assert.equal((await theirs.importer.importByCid(q.cid)).outcome, 'held')
  assert.equal(await theirs.store.isOwn(q.cid), false)
  assert.equal(theirs.proposals[0].source.own, undefined)
})

test('an own-wallet root held before as mirrored or imported is claimed as own when a record of it is imported', async (t) => {
  for (const origin of [peerOrigin('laptop'), ORIGIN.CID_IMPORT]) {
    const p = publish('Held before the wallet was here')
    const a = patch(p.cid, p.cid, 'Corrected elsewhere')
    const ctx = setupImport(t, [p, a], { wallet: author })
    await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin })
    const out = await ctx.importer.importByCid(a.cid)
    assert.equal(out.outcome, 'held', origin)
    assert.equal(ctx.proposals[0].source.own, true)
    for (const r of [p, a]) assert.equal(await ctx.store.isOwn(r.cid), true, origin)
    await assert.rejects(ctx.store.drop(p.cid), (e) => e.code === 'RECORD_NOT_DROPPABLE')
  }
})

test('an own record item is not approved while a memory of the owner points at its record', async (t) => {
  const p = publish('Mine twice')
  const ctx = setupImport(t, [p], { wallet: author })
  const { inboxId } = await ctx.importer.importByCid(p.cid)
  ctx.owned.push({ id: 'mem_restored', root: p.cid })
  await rejectsWith(ctx.inbox.approve(inboxId), 409, 'This is a record you published (memory mem_restored)')
  assert.deepEqual(ctx.written.created, [])
})

test('a withdrawal of an own record signed on another machine marks the owner\'s memory, with no notification', async (t) => {
  const p = publish('Published here')
  const w = invalidate(p.cid, 'Withdrawn from my laptop.')
  const ctx = setupImport(t, [w], { wallet: author })
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.OWN })
  ctx.owned.push({ id: 'mem_here', root: p.cid })
  const out = await ctx.importer.importByCid(w.cid)
  assert.equal(out.outcome, 'withdrawn')
  assert.equal(out.memoryId, 'mem_here')
  assert.deepEqual(ctx.calls.withdrawn, [[p.cid, w.record.createdAt]])
  assert.deepEqual(ctx.calls.notified, [])
  assert.equal(await ctx.store.isOwn(w.cid), true)

  // With no memory of the owner pointing at it, the withdrawal is only stored
  const q = publish('Not here')
  const wq = invalidate(q.cid)
  const none = setupImport(t, [q, wq], { wallet: author })
  const stored = await none.importer.importByCid(wq.cid)
  assert.equal(stored.outcome, 'stored')
  assert.deepEqual(none.calls.withdrawn, [])
})

test('the ipfs or federation feature off is 409 before any fetch', async (t) => {
  const p = publish()
  const ctx = setupImport(t, [p])
  for (const off of ['federation', 'ipfs']) {
    ctx.features.isEnabled = (id) => id !== off
    await assert.rejects(ctx.importer.importByCid(p.cid), (e) => e.status === 409 && new RegExp(off, 'i').test(e.message))
  }
  assert.deepEqual(ctx.calls.get, [])
  assert.equal(await ctx.store.has(p.cid), false)
})

test('the record approval hook points the approved memory at the proposed version', async () => {
  const calls = []
  const hook = pointApproved({ pointImported: async (id, at) => { calls.push([id, at]) } })
  await hook({ source: { cid: 'bafkreihead', root: 'bafkreiroot', author } }, { id: 'mem_1' })
  assert.deepEqual(calls, [['mem_1', { root: 'bafkreiroot', head: 'bafkreihead' }]])
  assert.equal(typeof require('../../server/services/memory-inbox').approvalHooks.record, 'function')
})

test('a newer version of a record whose item is still pending is not held a second time', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const ctx = setupImport(t, [p, a])
  const first = await ctx.importer.importByCid(p.cid)
  await assert.rejects(ctx.importer.importByCid(a.cid), (e) => e.status === 409 && /^Not held for review: another version of this record is waiting/.test(e.message) && e.message.includes(first.inboxId))
  assert.equal((await ctx.inbox.list()).items.length, 1)
  assert.equal(await ctx.store.has(a.cid), true, 'the patch is stored for when the owner decides')
})

const chain = (n) => {
  const p = publish()
  const all = [p]
  for (let i = 1; i < n; i++) all.push(patch(p.cid, all[all.length - 1].cid, `c${i}`))
  return all
}
const seed = (ctx, records) => records.reduce((q, r) => q.then(() => ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: ORIGIN.CID_IMPORT })), Promise.resolve())

test('with 50 records of a chain held, the 51st imports on its own', async (t) => {
  const all = chain(51)
  const ctx = setup(all)
  t.after(() => cleanup(ctx))
  await seed(ctx, all.slice(0, 50))
  const result = await ctx.importer.fetchWithDependencies(all[50].cid)
  assert.deepEqual(result.added, [all[50].cid])
  assert.deepEqual(ctx.calls.get, [all[50].cid])
})

test('re-importing a held head with more than 50 ancestors fetches nothing', async (t) => {
  const all = chain(60)
  const ctx = setup(all)
  t.after(() => cleanup(ctx))
  await seed(ctx, all)
  const result = await ctx.importer.fetchWithDependencies(all[59].cid)
  assert.deepEqual(result.added, [])
  assert.deepEqual(ctx.calls.get, [])
})

test('a fresh chain of exactly 50 imports, 51 is refused', async (t) => {
  const all = chain(51)
  const ctx = setup(all)
  t.after(() => cleanup(ctx))
  const ok = await ctx.importer.fetchWithDependencies(all[49].cid)
  assert.equal(ok.added.length, 50)
  const ctx2 = setup(all)
  t.after(() => cleanup(ctx2))
  await rejectsWith(ctx2.importer.fetchWithDependencies(all[50].cid), 400, 'This record depends on too many others')
})

test('a correction that keeps the text (only the tags change) is held as an edit, once', async (t) => {
  const p = publish('Same words')
  const a = make({ kind: 'patch', root: p.cid, target: p.cid, prev: p.cid, memory: { ...snapshot('Same words'), tags: ['a', 'b'] } })
  const ctx = setupImport(t, [p, a])
  const { inboxId } = await ctx.importer.importByCid(p.cid)
  const approved = await ctx.inbox.approve(inboxId)
  assert.equal(ctx.pointers.get(approved.memory.id).head, p.cid)
  ctx.imported.push({ id: approved.memory.id, root: p.cid, head: p.cid, text: 'Same words' })

  const out = await ctx.importer.importByCid(a.cid)
  assert.equal(out.outcome, 'edit-held')
  assert.equal(out.memoryId, approved.memory.id)
  await rejectsWith(ctx.importer.importByCid(a.cid), 409, 'This record is already waiting in the memory inbox')
  assert.equal((await ctx.inbox.list()).items.length, 1)

  const done = await ctx.inbox.approve(out.inboxId)
  assert.equal(done.updated, true)
  assert.deepEqual(ctx.written.updated.map(([id, data]) => [id, data.tags]), [[approved.memory.id, ['a', 'b']]])
  assert.equal(ctx.pointers.get(approved.memory.id).head, a.cid)
})

test('a withdrawn record: a patch the imported memory already has is stored, an older memory is refused', async (t) => {
  const p = publish('Before')
  const a = patch(p.cid, p.cid, 'After')
  const w = invalidate(p.cid)
  const ctx = setupImport(t, [p, a, w])
  await ctx.importer.importByCid(w.cid)
  ctx.imported.push({ id: 'mem_cur', root: p.cid, head: a.cid, text: 'After' })
  const out = await ctx.importer.importByCid(a.cid)
  assert.equal(out.outcome, 'stored')
  assert.equal(out.memoryId, 'mem_cur')

  const older = setupImport(t, [p, a, w])
  await older.importer.importByCid(w.cid)
  older.imported.push({ id: 'mem_old', root: p.cid, head: p.cid, text: 'Before' })
  await rejectsWith(older.importer.importByCid(a.cid), 409, 'This record was withdrawn by its author')
  assert.equal(ctx.proposals.length + older.proposals.length, 0)
})

test('an item pending when its record is withdrawn cannot be approved, and the withdrawal says the item is waiting', async (t) => {
  const p = publish('Soon withdrawn')
  const w = invalidate(p.cid, 'Wrong.')
  const ctx = setupImport(t, [p, w])
  const { inboxId } = await ctx.importer.importByCid(p.cid)
  const out = await ctx.importer.importByCid(w.cid)
  assert.equal(out.outcome, 'stored')
  assert.match(out.message, /waiting in the inbox/)
  assert.deepEqual(ctx.calls.notified, [])

  await rejectsWith(ctx.inbox.approve(inboxId), 409, 'This record was withdrawn by its author')
  assert.deepEqual((await ctx.inbox.list()).items.map((i) => i.id), [inboxId])
  const bulk = await ctx.inbox.bulk({ action: 'approve', ids: [inboxId] })
  assert.deepEqual(bulk.failed, [{ id: inboxId, status: 409, error: 'This record was withdrawn by its author' }])
  assert.deepEqual(ctx.written, { created: [], updated: [] })
  assert.equal(ctx.pointers.size, 0)
})

test('the approval check refuses a version that is not readable or that the lineage rejects', async (t) => {
  const p = publish('Root')
  const foreign = makeOther({ kind: 'patch', root: p.cid, target: p.cid, memory: snapshot('Not theirs') })
  const ctx = setupImport(t, [p, foreign])
  await ctx.importer.importByCid(p.cid)
  await ctx.store.add({ cid: foreign.cid, bytes: foreign.bytes, origin: ORIGIN.CID_IMPORT })
  const check = checkApprovable(createRecordService({ store: ctx.store, wallet: { author: () => null }, ipfs: {}, graph: {}, features: ctx.features }), ctx.graph)
  const item = (cid, root = p.cid) => ({ kind: 'record', source: { cid, root, author } })
  await check(item(p.cid))
  await assert.rejects(check(item(foreign.cid)), (e) => e.status === 409 && /not accepted/.test(e.message))
  const unheld = cidOf(Buffer.from('a version this server does not hold'))
  await assert.rejects(check(item(unheld)), (e) => e.status === 409)
  await assert.rejects(check(item(unheld, unheld)), (e) => e.status === 409)
})

test('a proposed timestamp later than its version or than now is clamped to the earlier of the two', async (t) => {
  const future = make({ kind: 'publish', memory: { ...snapshot('From the future'), timestamp: '9999-12-31T00:00:00.000Z' } })
  const ctx = setupImport(t, [future])
  await ctx.importer.importByCid(future.cid)
  assert.equal(ctx.proposals[0].proposed.timestamp, future.record.createdAt)

  const ahead = make({ kind: 'publish', memory: { ...snapshot('Signed ahead of time'), timestamp: '2027-06-01T00:00:00.000Z' }, createdAt: '2027-01-01T00:00:00.000Z' })
  const later = setupImport(t, [ahead])
  await later.importer.importByCid(ahead.cid)
  assert.equal(later.proposals[0].proposed.timestamp, later.clock.now.toISOString())

  const p = publish('On time')
  const fine = setupImport(t, [p])
  await fine.importer.importByCid(p.cid)
  assert.equal(fine.proposals[0].proposed.timestamp, '2026-12-10T00:00:00.000Z')
})

test('a held reason the inbox gives is a sentence, and an unknown one keeps its code', async (t) => {
  const p = publish('Decided')
  const ctx = setupImport(t, [p])
  const { inboxId } = await ctx.importer.importByCid(p.cid)
  await ctx.inbox.dismiss(inboxId)
  await rejectsWith(ctx.importer.importByCid(p.cid), 409, 'This record was approved or dismissed in the last 30 days')

  const q = publish('Full')
  const full = setupImport(t, [q])
  full.importer = createRecordImporter({ store: full.store, ipfs: full.ipfs, records: full.records, inbox: { list: async () => ({ items: [] }), propose: async () => ({ held: [], skipped: [{ index: 0, reason: 'inbox-full' }] }) }, graph: full.graph, notify: async () => {}, features: full.features })
  await rejectsWith(full.importer.importByCid(q.cid), 409, 'The memory inbox is full; approve or dismiss items first')
  full.importer = createRecordImporter({ store: full.store, ipfs: full.ipfs, records: full.records, inbox: { list: async () => ({ items: [] }), propose: async () => ({ held: [], skipped: [{ index: 0, reason: 'empty' }] }) }, graph: full.graph, notify: async () => {}, features: full.features })
  await rejectsWith(full.importer.importByCid(q.cid), 409, 'Not held for review: empty')
})

test('with Neo4j down an import is 503 before any fetch', async (t) => {
  const p = publish()
  const ctx = setupImport(t, [p])
  ctx.graph.isAvailable = async () => false
  await rejectsWith(ctx.importer.importByCid(p.cid), 503, 'Neo4j is not connected: importing a record needs the graph database')
  assert.deepEqual(ctx.calls.get, [])
  assert.equal(await ctx.store.has(p.cid), false)
})

test('imports run one at a time: two versions of one record imported at once hold one item', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const ctx = setupImport(t, [p, a])
  // The first hold is slow, so a second import running beside it would find nothing pending yet
  const propose = ctx.recording.propose
  ctx.recording.propose = async (list) => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    return propose(list)
  }
  const outcomes = await Promise.allSettled([ctx.importer.importByCid(p.cid), ctx.importer.importByCid(a.cid)])
  assert.deepEqual(outcomes.map((o) => o.status), ['fulfilled', 'rejected'])
  assert.equal(outcomes[1].reason.status, 409)
  assert.equal((await ctx.inbox.list()).items.length, 1)
})

test('a new record item is not approved for a record already imported into a memory; a correction is', async (t) => {
  const p = publish('Imported once')
  const ctx = setupImport(t, [p])
  await ctx.importer.fetchWithDependencies(p.cid)
  const check = checkApprovable(ctx.records, ctx.graph)
  await check({ kind: 'record', source: { cid: p.cid, root: p.cid, author } })
  ctx.imported.push({ id: 'mem_once', root: p.cid, head: p.cid, text: 'Imported once' })
  await rejectsWith(check({ kind: 'record', source: { cid: p.cid, root: p.cid, author } }), 409, 'This record is already imported')
  await check({ kind: 'record', source: { cid: p.cid, root: p.cid, author, memoryId: 'mem_once' } })
})

test('a withdrawal imported again does not notify again; a kept memory is said to stay in recall', async (t) => {
  const p = publish('Withdrawn twice')
  const w = invalidate(p.cid, 'Wrong.')
  const ctx = setupImport(t, [p, w])
  ctx.imported.push({ id: 'mem_w', root: p.cid, head: p.cid, text: 'Withdrawn twice' })
  await ctx.importer.importByCid(w.cid)
  const again = await ctx.importer.importByCid(w.cid)
  assert.equal(again.outcome, 'withdrawn')
  assert.equal(ctx.calls.notified.length, 1)

  const q = publish('Kept anyway')
  const wq = invalidate(q.cid)
  const kept = setupImport(t, [q, wq])
  kept.imported.push({ id: 'mem_k', root: q.cid, head: q.cid, text: 'Kept anyway', withdrawnAt: '2026-12-11T00:00:00.000Z', keptAt: '2026-12-11T01:00:00.000Z' })
  const out = await kept.importer.importByCid(wq.cid)
  assert.equal(out.outcome, 'withdrawn')
  assert.match(out.message, /kept/)
  assert.match(out.message, /still in recall/)
  assert.deepEqual(kept.calls.notified, [])
})

test('a withdrawal whose notification fails leaves the memory unmarked, so importing it again notifies and marks it', async (t) => {
  const p = publish('Withdrawn, told late')
  const w = invalidate(p.cid, 'Wrong.')
  const ctx = setupImport(t, [p, w])
  ctx.imported.push({ id: 'mem_late', root: p.cid, head: p.cid, text: 'Withdrawn, told late' })
  const failing = createRecordImporter({ store: ctx.store, ipfs: ctx.ipfs, records: ctx.records, inbox: ctx.recording, graph: ctx.graph, notify: async () => { throw new Error('notifications down') }, features: ctx.features })
  await assert.rejects(failing.importByCid(w.cid), /notifications down/)
  assert.deepEqual(ctx.calls.withdrawn, [])
  const out = await ctx.importer.importByCid(w.cid)
  assert.equal(out.outcome, 'withdrawn')
  assert.equal(ctx.calls.notified.length, 1)
  assert.deepEqual(ctx.calls.withdrawn, [[p.cid, w.record.createdAt]])
})

test('a dependency whose object file is missing is fetched again when a record that needs it is imported again', async (t) => {
  const p = publish('Root file lost')
  const a = patch(p.cid, p.cid, 'Patch kept')
  const ctx = setup([p, a])
  t.after(() => cleanup(ctx))
  await ctx.importer.fetchWithDependencies(a.cid)
  const file = path.join(ctx.dir, 'objects', `${p.cid}.json`)
  fs.rmSync(file)
  ctx.calls.get.length = 0
  const again = await ctx.importer.fetchWithDependencies(a.cid)
  assert.deepEqual(again.added, [])
  assert.deepEqual(ctx.calls.get, [p.cid])
  assert.equal(fs.readFileSync(file).equals(p.bytes), true)

  // A damaged one is left as it is: the store would not replace it
  fs.writeFileSync(file, '{not json')
  ctx.calls.get.length = 0
  await ctx.importer.fetchWithDependencies(a.cid)
  assert.deepEqual(ctx.calls.get, [])
})

test('a pin that fails partway takes back the pins the import added, and leaves earlier pins', async (t) => {
  const p = publish('Root')
  const a = patch(p.cid, p.cid, 'Two')
  const b = patch(p.cid, a.cid, 'Three')
  const ctx = setup([p, a, b])
  t.after(() => cleanup(ctx))
  ctx.pins.add(p.cid) // pinned before, for another reason
  const pinCid = ctx.ipfs.pinCid
  ctx.ipfs.pinCid = async (cid) => {
    if (cid === b.cid) throw new Error('down')
    return pinCid(cid)
  }
  await rejectsWith(ctx.importer.fetchWithDependencies(b.cid), 502, `Could not pin ${b.cid}`)
  assert.deepEqual(ctx.calls.unpin, [a.cid])
  assert.deepEqual([...ctx.pins], [p.cid])
  assert.deepEqual(await ctx.store.list(), [])
})

test('a store that fails partway takes back the pins of the records not stored', async (t) => {
  const p = publish('Root')
  const a = patch(p.cid, p.cid, 'Two')
  const ctx = setup([p, a])
  t.after(() => cleanup(ctx))
  const add = ctx.store.add
  ctx.store.add = async (input) => {
    if (input.cid === a.cid) throw new Error('disk full')
    return add(input)
  }
  await assert.rejects(ctx.importer.fetchWithDependencies(a.cid), /disk full/)
  assert.deepEqual(ctx.calls.unpin, [a.cid])
  assert.deepEqual([...ctx.pins], [p.cid], 'the stored root keeps its pin')
  assert.equal(await ctx.store.has(p.cid), true)
})

test('a damaged object file refuses the import before anything is pinned or stored', async (t) => {
  const p = publish('Root')
  const a = patch(p.cid, p.cid, 'Two')
  const b = patch(p.cid, a.cid, 'Three')
  const ctx = setup([p, a, b])
  t.after(() => cleanup(ctx))
  await ctx.store.add({ cid: a.cid, bytes: a.bytes, origin: ORIGIN.CID_IMPORT })
  fs.writeFileSync(path.join(ctx.dir, 'objects', `${a.cid}.json`), '{"damaged": true}')
  await rejectsWith(ctx.importer.fetchWithDependencies(b.cid), 409, `The stored file of record ${a.cid} is damaged and is not replaced`)
  assert.deepEqual(ctx.calls.pin, [])
  assert.equal(await ctx.store.has(p.cid), false)
  assert.equal(await ctx.store.has(b.cid), false)
})

test('a held record whose object file is missing or unreadable is fetched again and its file put back', async (t) => {
  const p = publish('Lost file')
  const ctx = setupImport(t, [p])
  await ctx.importer.importByCid(p.cid)
  const file = path.join(ctx.dir, 'objects', `${p.cid}.json`)
  fs.rmSync(file)
  ctx.calls.get.length = 0
  await rejectsWith(ctx.importer.importByCid(p.cid), 409, 'This record is already waiting in the memory inbox')
  assert.deepEqual(ctx.calls.get, [p.cid])
  assert.equal(fs.readFileSync(file).equals(p.bytes), true)
  assert.equal((await ctx.store.list()).length, 1)

  const q = publish('Damaged file')
  const damaged = setupImport(t, [q])
  await damaged.store.add({ cid: q.cid, bytes: q.bytes, origin: ORIGIN.CID_IMPORT })
  fs.writeFileSync(path.join(damaged.dir, 'objects', `${q.cid}.json`), '{not json')
  await assert.rejects(damaged.importer.importByCid(q.cid), (e) => e.status === 409 && e.message.includes(q.cid))
  assert.equal(fs.readFileSync(path.join(damaged.dir, 'objects', `${q.cid}.json`), 'utf8'), '{not json')
  assert.equal(damaged.proposals.length, 0)
})

// Records the mirror stored, held here with a peer origin; applyMirrored acts on them without fetching
const mirrored = (ctx, records) => records.reduce((q, r) => q.then(() => ctx.store.add({ cid: r.cid, bytes: r.bytes, origin: peerOrigin('peer-1') })), Promise.resolve())
const withoutIds = ({ id: _id, createdAt: _createdAt, ...item }) => item

test('a mirrored patch of an imported memory is held as the same edit an imported patch is', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const memory = { id: 'mem_imp', root: p.cid, head: p.cid, text: 'First wording, owner-edited', context: 'owner context', category: 'social', tags: ['mine'], importance: 0.9 }

  const viaImport = setupImport(t, [p, a])
  viaImport.imported.push({ ...memory })
  await viaImport.importer.importByCid(a.cid)

  const viaMirror = setupImport(t)
  await mirrored(viaMirror, [p, a])
  viaMirror.imported.push({ ...memory })
  const out = await viaMirror.importer.applyMirrored(a.cid)
  assert.equal(out.outcome, 'edit-held')
  assert.equal(out.cid, a.cid)
  assert.equal(out.kind, 'patch')
  assert.equal(out.root, p.cid)
  assert.equal(out.memoryId, 'mem_imp')
  assert.match(out.inboxId, /^inbox_/)
  assert.deepEqual(viaMirror.proposals, viaImport.proposals)
  const [held] = (await viaMirror.inbox.list()).items
  const [imported] = (await viaImport.inbox.list()).items
  assert.deepEqual(withoutIds(held), withoutIds(imported))
  assert.deepEqual(viaMirror.calls.get, [], 'nothing is fetched')
  assert.deepEqual(viaMirror.calls.pin, [])
})

test('a mirrored withdrawal of an imported memory marks it and notifies once, however often it is applied', async (t) => {
  const p = publish('To be withdrawn')
  const w = invalidate(p.cid, 'No longer true.')
  const ctx = setupImport(t)
  await mirrored(ctx, [p, w])
  ctx.imported.push({ id: 'mem_w', root: p.cid, head: p.cid, text: 'To be withdrawn' })
  const out = await ctx.importer.applyMirrored(w.cid)
  assert.equal(out.outcome, 'withdrawn')
  assert.equal(out.memoryId, 'mem_w')
  assert.deepEqual(ctx.calls.withdrawn, [[p.cid, w.record.createdAt]])
  assert.equal(ctx.calls.notified.length, 1)
  assert.equal(ctx.calls.notified[0].dedupKey, `record-withdrawn:${p.cid}`)
  assert.equal(ctx.calls.notified[0].body, 'No longer true.')

  const again = await ctx.importer.applyMirrored(w.cid)
  assert.equal(again.outcome, 'withdrawn')
  assert.equal(ctx.calls.notified.length, 1)
  assert.equal(ctx.proposals.length, 0)
})

test('a mirrored publish, note, patch with no imported memory or patch by another key is ignored', async (t) => {
  const p = publish('Theirs')
  const note = makeOther({ kind: 'annotate', root: p.cid, target: p.cid, note: 'A reader\'s note.' })
  const foreign = makeOther({ kind: 'patch', root: p.cid, target: p.cid, memory: snapshot('Hijacked') })
  const ctx = setupImport(t)
  await mirrored(ctx, [p, note, foreign])
  ctx.imported.push({ id: 'mem_p', root: p.cid, head: p.cid, text: 'Theirs' })
  for (const r of [p, note, foreign]) assert.deepEqual(await ctx.importer.applyMirrored(r.cid), { cid: r.cid, outcome: 'ignored' })

  const q = publish('Never imported')
  const a = patch(q.cid, q.cid, 'Corrected')
  const wq = invalidate(q.cid)
  await mirrored(ctx, [q, a, wq])
  for (const r of [a, wq]) assert.deepEqual(await ctx.importer.applyMirrored(r.cid), { cid: r.cid, outcome: 'ignored' })

  assert.equal(ctx.proposals.length, 0)
  assert.equal((await ctx.inbox.list()).items.length, 0)
  assert.deepEqual(ctx.calls.withdrawn, [])
  assert.deepEqual(ctx.calls.notified, [])
  assert.deepEqual(ctx.calls.get, [])
})

test('a mirrored record is ignored when it is not held, its root is not, or its root is this server\'s own', async (t) => {
  const p = publish('Mine')
  const a = patch(p.cid, p.cid, 'Mine, corrected')
  const ctx = setupImport(t, [p, a])
  assert.deepEqual(await ctx.importer.applyMirrored(a.cid), { cid: a.cid, outcome: 'ignored' })
  await mirrored(ctx, [a])
  assert.deepEqual(await ctx.importer.applyMirrored(a.cid), { cid: a.cid, outcome: 'ignored' })
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.OWN })
  ctx.imported.push({ id: 'mem_own', root: p.cid, head: p.cid, text: 'Mine' })
  assert.deepEqual(await ctx.importer.applyMirrored(a.cid), { cid: a.cid, outcome: 'ignored' })
  assert.equal(ctx.proposals.length, 0)
  assert.deepEqual(ctx.calls.get, [])
})

test('with Neo4j down a mirrored record is ignored, to be retried', async (t) => {
  const p = publish('Down')
  const w = invalidate(p.cid)
  const ctx = setupImport(t)
  await mirrored(ctx, [p, w])
  ctx.imported.push({ id: 'mem_d', root: p.cid, head: p.cid, text: 'Down' })
  ctx.graph.isAvailable = async () => false
  assert.deepEqual(await ctx.importer.applyMirrored(w.cid), { cid: w.cid, outcome: 'ignored', retry: true })
  assert.deepEqual(ctx.calls.withdrawn, [])
  assert.deepEqual(ctx.calls.notified, [])
})

test('a mirrored correction already waiting, or a patch of a withdrawn record, is ignored; other failures reject', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const ctx = setupImport(t)
  await mirrored(ctx, [p, a])
  ctx.imported.push({ id: 'mem_a', root: p.cid, head: p.cid, text: 'First wording' })
  assert.equal((await ctx.importer.applyMirrored(a.cid)).outcome, 'edit-held')
  assert.deepEqual(await ctx.importer.applyMirrored(a.cid), { cid: a.cid, outcome: 'ignored' })
  assert.equal((await ctx.inbox.list()).items.length, 1)

  const q = publish('Before')
  const b = patch(q.cid, q.cid, 'After')
  const w = invalidate(q.cid)
  const gone = setupImport(t)
  await mirrored(gone, [q, b, w])
  gone.imported.push({ id: 'mem_q', root: q.cid, head: q.cid, text: 'Before' })
  assert.deepEqual(await gone.importer.applyMirrored(b.cid), { cid: b.cid, outcome: 'ignored' })
  assert.equal(gone.proposals.length, 0)

  // A full inbox, or a notification that fails, is not an ordinary refusal: it rejects, so the mirror retries it
  const full = setupImport(t)
  await mirrored(full, [p, a])
  full.imported.push({ id: 'mem_f', root: p.cid, head: p.cid, text: 'First wording' })
  full.recording.propose = async () => ({ held: [], skipped: [{ index: 0, reason: 'inbox-full' }] })
  await rejectsWith(full.importer.applyMirrored(a.cid), 409, 'The memory inbox is full; approve or dismiss items first')
  const r = publish('Withdrawn, unheard')
  const wr = invalidate(r.cid)
  const silent = setupImport(t)
  await mirrored(silent, [r, wr])
  silent.imported.push({ id: 'mem_s', root: r.cid, head: r.cid, text: 'Withdrawn, unheard' })
  silent.importer = createRecordImporter({ store: silent.store, ipfs: silent.ipfs, records: silent.records, inbox: silent.recording, graph: silent.graph, notify: async () => { throw new Error('notifications down') }, features: silent.features })
  await assert.rejects(silent.importer.applyMirrored(wr.cid), /notifications down/)
})

test('a mirrored record waits for an import that is acting beside it', async (t) => {
  const q = publish('Imported now')
  const p = publish('Withdrawn by mirror')
  const w = invalidate(p.cid)
  const ctx = setupImport(t, [q])
  await mirrored(ctx, [p, w])
  ctx.imported.push({ id: 'mem_m', root: p.cid, head: p.cid, text: 'Withdrawn by mirror' })
  const order = []
  let applied = null
  const propose = ctx.recording.propose
  ctx.recording.propose = async (list) => {
    // The mirror applies while the import is holding its record
    applied = ctx.importer.applyMirrored(w.cid).then((out) => order.push(out.outcome))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const held = await propose(list)
    order.push('hold done')
    return held
  }
  order.push((await ctx.importer.importByCid(q.cid)).outcome)
  await applied
  assert.deepEqual(order, ['hold done', 'held', 'withdrawn'])
})

test('an import waiting on IPFS does not hold up another', async (t) => {
  const slow = publish('Slow to fetch')
  const fast = publish('Fast to fetch')
  const ctx = setupImport(t, [slow, fast])
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const getBlock = ctx.ipfs.getBlock
  ctx.ipfs.getBlock = async (cid) => {
    if (cid === slow.cid) await gate
    return getBlock(cid)
  }
  const waiting = ctx.importer.importByCid(slow.cid)
  assert.equal((await ctx.importer.importByCid(fast.cid)).outcome, 'held')
  release()
  assert.equal((await waiting).outcome, 'held')
  assert.equal((await ctx.inbox.list()).items.length, 2)
})

test('an import of a record by a blocked author, or on a blocked author\'s root, is 409 and nothing is pinned or stored', async (t) => {
  const p = publish('Blocked')
  const a = patch(p.cid, p.cid, 'Blocked, corrected')
  const ctx = setupImport(t, [p, a], { isBlocked: async (who) => who === author })
  for (const r of [p, a]) await rejectsWith(ctx.importer.importByCid(r.cid), 409, 'This author is blocked on this server')
  assert.deepEqual(ctx.calls.pin, [])
  assert.deepEqual(await ctx.store.list(), [])
  assert.equal(ctx.proposals.length, 0)

  const note = makeOther({ kind: 'annotate', root: p.cid, target: p.cid, note: 'On a blocked root.' })
  const onRoot = setupImport(t, [p, note], { isBlocked: async (who) => who === author })
  await rejectsWith(onRoot.importer.importByCid(note.cid), 409, 'This author is blocked on this server')
  assert.deepEqual(onRoot.calls.pin, [])
  assert.deepEqual(await onRoot.store.list(), [])

  // The root already held (imported before its author was blocked): a note by an unblocked key on it is refused
  const held = setupImport(t, [p, note], { isBlocked: async (who) => who === author })
  await held.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.CID_IMPORT })
  await rejectsWith(held.importer.importByCid(note.cid), 409, 'This author is blocked on this server')
  assert.equal(await held.store.has(note.cid), false)

  const other = setupImport(t, [p], { isBlocked: async (who) => who === otherAuthor })
  assert.equal((await other.importer.importByCid(p.cid)).outcome, 'held')

  // Only the note's author is blocked, not the root's
  const byNote = setupImport(t, [p, note], { isBlocked: async (who) => who === otherAuthor })
  await rejectsWith(byNote.importer.importByCid(note.cid), 409, 'This author is blocked on this server')
  assert.deepEqual(byNote.calls.pin, [])
  assert.deepEqual(await byNote.store.list(), [])
})

test('a mirrored correction or withdrawal by a blocked author is ignored and not retried, as importing it is refused', async (t) => {
  const p = publish('Corrected later')
  const a = patch(p.cid, p.cid, 'Corrected')
  const q = publish('Withdrawn later')
  const w = invalidate(q.cid, 'Not true.')
  const blocked = { value: true }
  const ctx = setupImport(t, [], { isBlocked: async (who) => blocked.value && who === author })
  await mirrored(ctx, [p, a, q, w])
  ctx.imported.push({ id: 'mem_p', root: p.cid, head: p.cid, text: 'Corrected later' }, { id: 'mem_q', root: q.cid, head: q.cid, text: 'Withdrawn later' })

  for (const r of [a, w]) assert.deepEqual(await ctx.importer.applyMirrored(r.cid), { cid: r.cid, outcome: 'ignored' })
  ctx.graph.isAvailable = async () => false
  for (const r of [a, w]) assert.deepEqual(await ctx.importer.applyMirrored(r.cid), { cid: r.cid, outcome: 'ignored' })
  ctx.graph.isAvailable = async () => true
  await rejectsWith(ctx.importer.importByCid(a.cid), 409, 'This author is blocked on this server')
  assert.equal(ctx.proposals.length, 0)
  assert.deepEqual(ctx.calls.withdrawn, [])
  assert.deepEqual(ctx.calls.notified, [])

  blocked.value = false
  assert.equal((await ctx.importer.applyMirrored(a.cid)).outcome, 'edit-held')
  assert.equal((await ctx.importer.applyMirrored(w.cid)).outcome, 'withdrawn')
})

test('with Neo4j down only a correction or withdrawal of a held root that is not this server\'s asks to be retried', async (t) => {
  const p = publish('Theirs')
  const note = makeOther({ kind: 'annotate', root: p.cid, target: p.cid, note: 'A reader\'s note.' })
  const foreign = makeOther({ kind: 'patch', root: p.cid, target: p.cid, memory: snapshot('Hijacked') })
  const own = publish('Mine')
  const ownPatch = patch(own.cid, own.cid, 'Mine, corrected')
  const unheld = publish('Never here')
  const unheldWithdrawal = invalidate(unheld.cid)
  const w = invalidate(p.cid)
  const ctx = setupImport(t)
  await ctx.store.add({ cid: own.cid, bytes: own.bytes, origin: ORIGIN.OWN })
  await mirrored(ctx, [p, note, foreign, ownPatch, unheldWithdrawal, w])
  ctx.graph.isAvailable = async () => false

  for (const r of [p, note, foreign, ownPatch, unheldWithdrawal]) {
    assert.deepEqual(await ctx.importer.applyMirrored(r.cid), { cid: r.cid, outcome: 'ignored' }, r.record.kind)
  }
  assert.deepEqual(await ctx.importer.applyMirrored(w.cid), { cid: w.cid, outcome: 'ignored', retry: true })
})

test('with propose, a mirrored publish is held as the same untrusted record item an import gives, at its current version', async (t) => {
  const p = publish('A mirrored thought')
  const a = patch(p.cid, p.cid, 'A mirrored thought, corrected')

  // Importing the patch by CID holds the record's current version, as nothing was imported from it yet
  const viaImport = setupImport(t, [p, a])
  await viaImport.importer.importByCid(a.cid)

  const viaMirror = setupImport(t)
  await mirrored(viaMirror, [p, a])
  // Without propose it is only stored
  assert.deepEqual(await viaMirror.importer.applyMirrored(p.cid), { cid: p.cid, outcome: 'ignored' })
  const out = await viaMirror.importer.applyMirrored(p.cid, { propose: true })
  assert.equal(out.outcome, 'held')
  assert.match(out.inboxId, /^inbox_/)
  assert.deepEqual(viaMirror.proposals, viaImport.proposals)
  const [held] = (await viaMirror.inbox.list()).items
  assert.equal(held.kind, 'record')
  assert.deepEqual(held.source, { cid: a.cid, root: p.cid, author })
  assert.equal(held.proposed.text, 'A mirrored thought, corrected')
  assert.deepEqual(viaMirror.calls.get, [], 'nothing is fetched')

  // Proposed again: one of its versions already waits, so it is ignored, not refused
  assert.deepEqual(await viaMirror.importer.applyMirrored(p.cid, { propose: true }), { cid: p.cid, outcome: 'ignored' })
  assert.equal((await viaMirror.inbox.list()).items.length, 1)
  // propose acts on a publish only: a patch with no imported memory is still ignored
  assert.deepEqual(await viaMirror.importer.applyMirrored(a.cid, { propose: true }), { cid: a.cid, outcome: 'ignored' })
})

test('a mirrored publish is not proposed when imported, withdrawn, by a blocked author or own; with Neo4j down it is retried', async (t) => {
  const p = publish('Imported already')
  const ctx = setupImport(t)
  await mirrored(ctx, [p])
  ctx.imported.push({ id: 'mem_i', root: p.cid, head: p.cid, text: 'Imported already' })
  assert.deepEqual(await ctx.importer.applyMirrored(p.cid, { propose: true }), { cid: p.cid, outcome: 'ignored' })

  const q = publish('Withdrawn')
  const w = invalidate(q.cid)
  await mirrored(ctx, [q, w])
  assert.deepEqual(await ctx.importer.applyMirrored(q.cid, { propose: true }), { cid: q.cid, outcome: 'ignored' })

  const r = publish('Blocked')
  const blocked = setupImport(t, [], { isBlocked: async (who) => who === author })
  await mirrored(blocked, [r])
  assert.deepEqual(await blocked.importer.applyMirrored(r.cid, { propose: true }), { cid: r.cid, outcome: 'ignored' })

  const o = publish('Own')
  await ctx.store.add({ cid: o.cid, bytes: o.bytes, origin: ORIGIN.OWN })
  assert.deepEqual(await ctx.importer.applyMirrored(o.cid, { propose: true }), { cid: o.cid, outcome: 'ignored' })

  const d = publish('Graph down')
  await mirrored(ctx, [d])
  ctx.graph.isAvailable = async () => false
  assert.deepEqual(await ctx.importer.applyMirrored(d.cid, { propose: true }), { cid: d.cid, outcome: 'ignored', retry: true })
  assert.equal(ctx.proposals.length + blocked.proposals.length, 0)
})

test('a version the owner decided in the last 30 days is an ordinary refusal for a mirrored record; import still says why', async (t) => {
  const p = publish('First wording')
  const a = patch(p.cid, p.cid, 'Second wording')
  const ctx = setupImport(t, [p, a])
  await mirrored(ctx, [p])
  ctx.imported.push({ id: 'mem_r', root: p.cid, head: p.cid, text: 'First wording' })
  ctx.recording.propose = async () => ({ held: [], skipped: [{ index: 0, reason: 'recently-decided' }] })
  await rejectsWith(ctx.importer.importByCid(a.cid), 409, 'This record was approved or dismissed in the last 30 days')
  assert.deepEqual(await ctx.importer.applyMirrored(a.cid), { cid: a.cid, outcome: 'ignored' })
})

test('a proposal is ignored, not retried, while the inbox is half full or full; a correction meeting a full inbox still rejects', async (t) => {
  const p = publish('Waits for room')
  const ctx = setupImport(t)
  await mirrored(ctx, [p])
  const list = ctx.recording.list
  ctx.recording.list = async () => ({ items: Array.from({ length: 100 }, (_, i) => ({ id: `inbox_${i}`, kind: 'model' })), cap: 200 })
  assert.deepEqual(await ctx.importer.applyMirrored(p.cid, { propose: true }), { cid: p.cid, outcome: 'ignored' })
  assert.equal(ctx.proposals.length, 0)

  ctx.recording.list = list
  ctx.recording.propose = async () => ({ held: [], skipped: [{ index: 0, reason: 'inbox-full' }] })
  assert.deepEqual(await ctx.importer.applyMirrored(p.cid, { propose: true }), { cid: p.cid, outcome: 'ignored' })

  const q = publish('First wording')
  const a = patch(q.cid, q.cid, 'Second wording')
  await mirrored(ctx, [q, a])
  ctx.imported.push({ id: 'mem_q', root: q.cid, head: q.cid, text: 'First wording' })
  await rejectsWith(ctx.importer.applyMirrored(a.cid), 409, 'The memory inbox is full; approve or dismiss items first')
})

test('a mirrored withdrawal of an own record signed on another machine marks the owner\'s memory, with no notification', async (t) => {
  const p = publish('Published here, withdrawn on my laptop')
  const a = patch(p.cid, p.cid, 'Corrected on my laptop')
  const w = invalidate(p.cid, 'Withdrawn from my laptop.')
  const ctx = setupImport(t, [], { wallet: author })
  await ctx.store.add({ cid: p.cid, bytes: p.bytes, origin: ORIGIN.OWN })
  await mirrored(ctx, [w])
  ctx.owned.push({ id: 'mem_here', root: p.cid })

  ctx.graph.isAvailable = async () => false
  assert.deepEqual(await ctx.importer.applyMirrored(w.cid), { cid: w.cid, outcome: 'ignored', retry: true })
  ctx.graph.isAvailable = async () => true
  const out = await ctx.importer.applyMirrored(w.cid)
  assert.equal(out.outcome, 'withdrawn')
  assert.equal(out.memoryId, 'mem_here')
  assert.deepEqual(ctx.calls.withdrawn, [[p.cid, w.record.createdAt]])
  assert.deepEqual(ctx.calls.notified, [])

  // With no memory of the owner pointing at the root it is ignored; an own patch is ignored as before
  const q = publish('Not here')
  const wq = invalidate(q.cid)
  const none = setupImport(t, [], { wallet: author })
  await none.store.add({ cid: q.cid, bytes: q.bytes, origin: ORIGIN.OWN })
  await mirrored(none, [wq])
  assert.deepEqual(await none.importer.applyMirrored(wq.cid), { cid: wq.cid, outcome: 'ignored' })
  await ctx.store.add({ cid: a.cid, bytes: a.bytes, origin: ORIGIN.OWN })
  assert.deepEqual(await ctx.importer.applyMirrored(a.cid), { cid: a.cid, outcome: 'ignored' })
})
