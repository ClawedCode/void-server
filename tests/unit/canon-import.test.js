// A subscribed canon's records come in through the record importer (ADR 0028): verified, stored, held in the memory
// inbox under the canon's scope (or approved at once in auto mode), and never when the owner's local layer already
// has the record.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildRecord } = require('../../server/services/federation/records/record-format')
const { createRecordStore } = require('../../server/services/federation/records/record-store')
const { createRecordImporter, pointApproved, checkApprovable } = require('../../server/services/federation/records/record-import')
const { createRecordService } = require('../../server/services/federation/records/record-service')
const { createMemoryInbox } = require('../../server/services/memory-inbox')

const keys = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 31))
const author = bs58.encode(keys.publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys.secretKey))
const snapshot = (text) => ({ text, context: '', category: 'emergence', tags: ['a'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
let tick = 0
const make = (fields) => buildRecord({ author, createdAt: new Date(Date.UTC(2026, 11, 11, 0, 0, tick++)).toISOString(), prev: null, root: null, target: null, memory: null, note: null, ...fields }, sign)
const publish = (text) => make({ kind: 'publish', memory: snapshot(text) })
const CANON = 'bafkreiffpnjpyhcrcmjkszxyjnbd63lvm4hictvujyzfkwx6lkikyrktdy'
const SCOPE = `canon:${CANON}`

function setup(t, records, { blocked = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canon-import-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createRecordStore({ dir: path.join(dir, 'records') })
  const blocks = new Map(records.map((r) => [r.cid, r.bytes]))
  const ipfs = {
    getBlock: async (cid) => {
      if (!blocks.has(cid)) throw new Error('not found')
      return blocks.get(cid)
    },
    pinCid: async () => {},
    unpin: async () => {},
    pinnedCids: async () => []
  }
  const features = { isEnabled: () => true }
  const service = createRecordService({ store, wallet: { author: () => null, holds: () => false }, ipfs: {}, graph: { setRecordPointers: async () => {} }, features })
  const imported = [] // memories pointing at a record: { id, root, scope }
  const owned = []
  const graph = {
    isAvailable: async () => true,
    memoriesByRoot: async (root) => imported.filter((m) => m.root === root).map((m) => ({ withdrawnAt: null, keptAt: null, ...m })),
    ownMemoriesByRoot: async (root) => owned.filter((m) => m.root === root),
    markWithdrawn: async () => {}
  }
  const created = []
  const inbox = createMemoryInbox({
    file: path.join(dir, 'inbox.json'),
    createMemory: async (data) => {
      const memory = { id: `mem_${created.length + 1}`, ...data }
      created.push(memory)
      return memory
    },
    updateMemory: async (id, data) => ({ id, ...data }),
    memoryExists: async () => false,
    isAvailable: async () => true,
    beforeApprove: { record: (item) => checkApprovable(service, graph)(item) },
    afterCreate: { record: pointApproved(service) }
  })
  const importer = createRecordImporter({ store, ipfs, records: service, inbox, graph, notify: async () => {}, features, isBlocked: async (a) => blocked.includes(a), now: () => new Date('2026-12-13T00:00:00.000Z') })
  return { importer, inbox, imported, owned, created, store }
}

test('review mode holds the record in the inbox under the canon scope, naming the canon', async (t) => {
  const p = publish('A thread of the commons')
  const ctx = setup(t, [p])
  const out = await ctx.importer.importForCanon(p.cid, { canon: CANON, name: 'Loom', auto: false })
  assert.equal(out.outcome, 'held')
  const [item] = (await ctx.inbox.list()).items
  assert.equal(item.kind, 'record')
  assert.equal(item.proposed.scope, SCOPE)
  assert.equal(item.source.canon, CANON)
  assert.match(item.reason, /^In canon Loom by /)
  // Asked again while it waits: pending, not a second item
  const again = await ctx.importer.importForCanon(p.cid, { canon: CANON, name: 'Loom', auto: false })
  assert.deepEqual([again.outcome, again.inboxId], ['pending', item.id])
  assert.equal((await ctx.inbox.list()).items.length, 1)
})

test('auto mode approves through the same inbox path, so the memory is an untrusted import in the canon scope', async (t) => {
  const p = publish('Accepted by subscription')
  const ctx = setup(t, [p])
  const out = await ctx.importer.importForCanon(p.cid, { canon: CANON, name: 'Loom', auto: true })
  assert.equal(out.outcome, 'accepted')
  assert.equal(ctx.created.length, 1)
  assert.equal(ctx.created[0].scope, SCOPE)
  assert.equal(ctx.created[0].source, 'record')
  assert.equal((await ctx.inbox.list()).items.length, 0)
})

test('the local layer wins: a record a memory here already points at is not brought in again', async (t) => {
  const p = publish('Already mine')
  const q = publish('Imported before')
  const r = publish('In this canon')
  const ctx = setup(t, [p, q, r])
  ctx.owned.push({ id: 'mem_own', root: p.cid, withdrawnAt: null })
  ctx.imported.push({ id: 'mem_imp', root: q.cid, scope: 'shared' }, { id: 'mem_canon', root: r.cid, scope: SCOPE })
  const outcomes = []
  for (const x of [p, q, r]) outcomes.push((await ctx.importer.importForCanon(x.cid, { canon: CANON, name: 'Loom', auto: true })).outcome)
  assert.deepEqual(outcomes, ['local', 'local', 'in-canon'])
  assert.equal(ctx.created.length, 0)
})

test('a withdrawn record, a record that is not a root and a blocked author are not brought in', async (t) => {
  const p = publish('Withdrawn later')
  const w = make({ kind: 'invalidate', root: p.cid, target: p.cid })
  const q = publish('Corrected')
  const patch = make({ kind: 'patch', root: q.cid, target: q.cid, prev: q.cid, memory: snapshot('Corrected twice') })
  const ctx = setup(t, [p, w, q, patch])
  await ctx.importer.fetchWithDependencies(w.cid)
  assert.equal((await ctx.importer.importForCanon(p.cid, { canon: CANON, name: 'Loom' })).outcome, 'withdrawn')
  assert.equal((await ctx.importer.importForCanon(patch.cid, { canon: CANON, name: 'Loom' })).outcome, 'not-root')

  const s = publish('Blocked author')
  const blockedCtx = setup(t, [s], { blocked: [author] })
  await assert.rejects(blockedCtx.importer.importForCanon(s.cid, { canon: CANON, name: 'Loom' }), (e) => e.status === 409 && /blocked/.test(e.message))
})

test('a record the owner dismissed recently is settled as decided', async (t) => {
  const p = publish('Dismissed by the owner')
  const ctx = setup(t, [p])
  const held = await ctx.importer.importForCanon(p.cid, { canon: CANON, name: 'Loom' })
  await ctx.inbox.dismiss(held.inboxId)
  assert.equal((await ctx.importer.importForCanon(p.cid, { canon: CANON, name: 'Loom' })).outcome, 'decided')
})
