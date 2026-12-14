// Memory review inbox: proposals are held in data/memories/inbox.json (nothing written to the graph, nothing
// embedded), then approved (optionally edited) through the normal create path or dismissed with a tombstone.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { createMemoryInbox, validateBulk, isInboxId, MAX_ITEMS, registerApprovalHook, registerApprovalCheck, isUntrustedSource } = require('../../server/services/memory-inbox')

const DAY = 24 * 60 * 60 * 1000

const setup = (t, overrides = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-inbox-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'memories', 'inbox.json')
  const clock = { at: Date.parse('2026-12-01T00:00:00Z') }
  const created = []
  const notified = []
  const hooks = []
  let n = 0
  const inbox = createMemoryInbox({
    file,
    now: () => new Date(clock.at),
    randomId: () => (n++).toString(16).padStart(16, '0'),
    createMemory: async (data) => { created.push(data); return { id: data.id || `mem_${created.length}`, ...data } },
    memoryExists: async () => false,
    isAvailable: async () => true,
    afterCreate: {
      federation: async (item, memory) => { hooks.push({ kind: 'federation', source: item.source, memoryId: memory.id }) },
      marketplace: async (item, memory) => { hooks.push({ kind: 'marketplace', source: item.source, memoryId: memory.id }) }
    },
    notify: (count) => notified.push(count),
    ...overrides
  })
  return { inbox, file, clock, created, notified, hooks }
}

const modelProposal = (text, extra = {}) => ({
  kind: 'model',
  reason: 'Proposed by the model in a chat reply',
  source: { chatId: 'chat-1', templateId: 'tpl' },
  proposed: { text, category: 'social', importance: 0.7, tags: ['cats'], scope: 'space:work', ...extra }
})

test('a model proposal is held with its reason, source and proposed fields; nothing reaches the graph', async (t) => {
  const { inbox, file, created, notified } = setup(t)
  const out = await inbox.propose([modelProposal('Ana likes cats')])
  assert.equal(out.held.length, 1)
  assert.deepEqual(out.skipped, [])
  const [item] = out.held
  assert.ok(isInboxId(item.id), item.id)
  assert.equal(item.kind, 'model')
  assert.equal(item.reason, 'Proposed by the model in a chat reply')
  assert.deepEqual(item.source, { chatId: 'chat-1', templateId: 'tpl' })
  assert.deepEqual(item.proposed, { text: 'Ana likes cats', context: '', category: 'social', importance: 0.7, tags: ['cats'], scope: 'space:work' })
  assert.match(item.hash, /^[a-f0-9]{64}$/)
  assert.equal(item.createdAt, '2026-12-01T00:00:00.000Z')
  assert.equal(created.length, 0, 'not written and not embedded until approved')
  assert.deepEqual(notified, [1])
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(stored.items.length, 1)
  assert.equal(stored.settings.autoApproveModel, false)
})

test('proposals are normalised: text clipped, unknown fields dropped, a bad scope refused', async (t) => {
  const { inbox } = setup(t)
  const out = await inbox.propose([
    { kind: 'model', reason: 'r', proposed: { text: 'x'.repeat(5000), importance: 7, tags: 'nope', category: 'Bad Category!', embedding: [1] } },
    { kind: 'model', reason: 'r', proposed: { text: '   ' } },
    { kind: 'model', reason: 'r', proposed: { text: 'scoped', scope: 'room:1' } },
    { kind: 'unknown', reason: 'r', proposed: { text: 'y' } }
  ])
  assert.equal(out.held.length, 1)
  const p = out.held[0].proposed
  assert.equal(p.text.length, 4000)
  assert.equal(p.importance, 1)
  assert.deepEqual(p.tags, [])
  assert.equal(p.category, 'emergence')
  assert.equal(p.scope, 'shared')
  assert.equal(p.embedding, undefined)
  assert.deepEqual(out.skipped.map(s => s.reason), ['empty', 'invalid-scope', 'invalid-kind'])
})

test('the same text is not held twice while it is pending', async (t) => {
  const { inbox } = setup(t)
  await inbox.propose([modelProposal('Ana likes cats')])
  const again = await inbox.propose([modelProposal('  ana LIKES   cats ')])
  assert.equal(again.held.length, 0)
  assert.deepEqual(again.skipped.map(s => s.reason), ['duplicate-pending'])
  assert.equal((await inbox.list()).count, 1)
})

test('the inbox is capped: new proposals are refused while it is full, pending ones are kept', async (t) => {
  const { inbox } = setup(t, { cap: 2 })
  const out = await inbox.propose([modelProposal('one'), modelProposal('two'), modelProposal('three')])
  assert.deepEqual(out.held.map(i => i.proposed.text), ['one', 'two'])
  assert.deepEqual(out.skipped.map(s => s.reason), ['inbox-full'])
  const list = await inbox.list()
  assert.equal(list.count, 2)
  assert.equal(list.cap, 2)
  assert.ok(MAX_ITEMS >= 100)
})

test('approve writes through the create path with the owner edits, then forgets the item', async (t) => {
  const { inbox, created, notified } = setup(t)
  const { held: [item] } = await inbox.propose([modelProposal('Ana likes cats')])
  const out = await inbox.approve(item.id, { content: 'Ana loves cats', category: 'void', scope: 'person:ana' })
  assert.deepEqual(out.edited, ['content', 'category', 'scope'])
  assert.equal(out.memory.id, 'mem_1')
  assert.deepEqual(created, [{
    content: { text: 'Ana loves cats', context: '', impact: '', significance: 'normal' },
    category: 'void',
    importance: 0.7,
    tags: ['cats'],
    scope: 'person:ana',
    stage: 1,
    type: 'observation',
    source: 'llm-extracted'
  }])
  assert.equal((await inbox.list()).count, 0)
  assert.deepEqual(notified, [1, 0])
  // Approved text is remembered, so the model proposing it again does not refill the inbox
  const again = await inbox.propose([modelProposal('Ana likes cats')])
  assert.deepEqual(again.skipped.map(s => s.reason), ['recently-decided'])
})

test('onApproved runs after a complete approval (the shared inbox queues model proposals for analysis), never after a failed one', async (t) => {
  const approved = []
  const { inbox } = setup(t, { onApproved: (item, memory) => approved.push([item.kind, memory.id]) })
  const { held: [model] } = await inbox.propose([modelProposal('Ana likes cats')])
  await inbox.approve(model.id)
  assert.deepEqual(approved, [['model', 'mem_1']])
  const failing = setup(t, { createMemory: async () => { throw new Error('graph down') }, onApproved: () => assert.fail('not on a failed approval') })
  const { held: [item] } = await failing.inbox.propose([modelProposal('Ana likes dogs')])
  await assert.rejects(failing.inbox.approve(item.id), /graph down/)
})

test('approve without edits keeps the proposed scope', async (t) => {
  const { inbox, created } = setup(t)
  const { held: [item] } = await inbox.propose([modelProposal('Ana likes cats')])
  await inbox.approve(item.id)
  assert.equal(created[0].scope, 'space:work')
})

test('approve validates edits and refuses unknown items, a down graph and id conflicts', async (t) => {
  const { inbox, created } = setup(t)
  const { held: [item] } = await inbox.propose([modelProposal('Ana likes cats')])
  await assert.rejects(inbox.approve(item.id, { scope: 'room:1' }), (err) => err.status === 400)
  await assert.rejects(inbox.approve(item.id, { content: '  ' }), (err) => err.status === 400)
  await assert.rejects(inbox.approve(item.id, { content: 'x'.repeat(4001) }), (err) => err.status === 400)
  await assert.rejects(inbox.approve(item.id, { category: 'Not ok!' }), (err) => err.status === 400)
  await assert.rejects(inbox.approve(item.id, { importance: 0.9 }), (err) => err.status === 400 && /importance/.test(err.message))
  await assert.rejects(inbox.approve('inbox_ffffffffffffffff'), (err) => err.status === 404)
  assert.equal(created.length, 0)
  assert.equal((await inbox.list()).count, 1)

  const down = setup(t, { isAvailable: async () => false })
  const { held: [d] } = await down.inbox.propose([modelProposal('x')])
  await assert.rejects(down.inbox.approve(d.id), (err) => err.status === 503)
  assert.equal((await down.inbox.list()).count, 1, 'item stays while the graph is down')

  const taken = setup(t, { memoryExists: async (id) => id === 'fed_peer_042' })
  const { held: [f] } = await taken.inbox.propose([{ kind: 'federation', reason: 'r', source: { sourceServerId: 'void-peer', contentHash: 'h' }, proposed: { id: 'fed_peer_042', text: 'y' } }])
  await assert.rejects(taken.inbox.approve(f.id), (err) => err.status === 409)
  assert.equal((await taken.inbox.list()).count, 1)
})

test('a failed write puts the item back', async (t) => {
  const { inbox } = setup(t, { createMemory: async () => { throw new Error('write failed') } })
  const { held: [item] } = await inbox.propose([modelProposal('Ana likes cats')])
  await assert.rejects(inbox.approve(item.id), /write failed/)
  const list = await inbox.list()
  assert.deepEqual(list.items.map(i => i.id), [item.id])
})

test('approving a federation or marketplace item records its origin after the write', async (t) => {
  const { inbox, created, hooks } = setup(t)
  const { held: [fed, market] } = await inbox.propose([
    { kind: 'federation', reason: 'Imported from peer void-peer', source: { sourceServerId: 'void-peer', originalId: 'mem_042', contentHash: 'abc' }, proposed: { id: 'fed_peer_042', text: 'peer memory', timestamp: '2026-01-01T00:00:00.000Z' } },
    { kind: 'marketplace', reason: 'Imported from IPFS', source: { cid: 'bafy1', sourceServerId: 'void-peer' }, proposed: { id: 'mem_9', text: 'ipfs memory' } }
  ])
  await inbox.approve(fed.id)
  await inbox.approve(market.id)
  assert.equal(created[0].id, 'fed_peer_042')
  assert.equal(created[0].source, 'federation')
  assert.equal(created[0].scope, 'shared')
  assert.equal(created[0].timestamp, '2026-01-01T00:00:00.000Z')
  assert.equal(created[1].source, 'marketplace')
  assert.deepEqual(hooks, [
    { kind: 'federation', source: { sourceServerId: 'void-peer', originalId: 'mem_042', contentHash: 'abc' }, memoryId: 'fed_peer_042' },
    { kind: 'marketplace', source: { cid: 'bafy1', sourceServerId: 'void-peer' }, memoryId: 'mem_9' }
  ])
})

const recordProposal = (text, source = {}, extra = {}) => ({
  kind: 'record',
  reason: 'Published record by 7xKXtg2C…',
  source: { cid: 'bafkreihead', root: 'bafkreiroot', author: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', ...source },
  proposed: { text, context: 'from a record', category: 'void', tags: ['a'], importance: 0.6, stage: 2, timestamp: '2026-12-10T00:00:00.000Z', scope: 'shared' },
  ...extra
})

test('a record proposal is held as untrusted and approved through the create path with source record', async (t) => {
  const { inbox, created } = setup(t)
  assert.equal(isUntrustedSource('record'), true)
  assert.doesNotThrow(() => registerApprovalHook('record', async () => {}))
  const { held: [item], skipped } = await inbox.propose([recordProposal('A published thought')])
  assert.deepEqual(skipped, [])
  assert.equal(item.kind, 'record')
  assert.deepEqual(item.source, { cid: 'bafkreihead', root: 'bafkreiroot', author: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' })
  const out = await inbox.approve(item.id)
  assert.equal(out.updated, undefined)
  assert.equal(created.length, 1)
  assert.equal(created[0].source, 'record')
  assert.equal(created[0].scope, 'shared')
  assert.deepEqual(created[0].content, { text: 'A published thought', context: 'from a record', impact: '', significance: 'normal' })
})

test('an item that changes an existing memory keeps its previous text and is approved through updateMemory', async (t) => {
  const updated = []
  const hooks = []
  const { inbox, created } = setup(t, {
    updateMemory: async (id, data) => { updated.push([id, data]); return { id, scope: 'shared', category: data.category, ...data } },
    memoryExists: async (id) => id === 'mem_imported',
    afterCreate: { record: async (item, memory) => { hooks.push([item.source.cid, memory.id]) } }
  })
  const proposal = recordProposal('The corrected thought', { memoryId: 'mem_imported', cid: 'bafkreipatch' }, { previous: { text: 'x'.repeat(5000) } })
  const { held: [item] } = await inbox.propose([proposal])
  assert.equal(item.source.memoryId, 'mem_imported')
  assert.equal(item.previous.text.length, 4000, 'previous text is clipped like text')

  const out = await inbox.approve(item.id, { content: 'The corrected thought, owner-edited', category: 'social' })
  assert.equal(out.updated, true)
  assert.equal(out.memory.id, 'mem_imported')
  assert.equal(created.length, 0, 'not created')
  assert.deepEqual(updated, [['mem_imported', {
    content: { text: 'The corrected thought, owner-edited', context: 'from a record' },
    category: 'social',
    tags: ['a'],
    importance: 0.6,
    stage: 2
  }]])
  assert.deepEqual(hooks, [['bafkreipatch', 'mem_imported']])
  assert.equal((await inbox.list()).count, 0)
})

test('an item for a memory that no longer exists is 409 and stays; a scope edit on it is 400', async (t) => {
  const updated = []
  const { inbox } = setup(t, { updateMemory: async (id, data) => { updated.push(id); return { id, ...data } }, memoryExists: async () => false })
  const { held: [item] } = await inbox.propose([recordProposal('The corrected thought', { memoryId: 'mem_gone' }, { previous: { text: 'old' } })])
  await assert.rejects(inbox.approve(item.id), (err) => err.status === 409 && err.message === 'The memory this change applies to no longer exists')
  await assert.rejects(inbox.approve(item.id, { scope: 'space:work' }), (err) => err.status === 400)
  assert.deepEqual(updated, [])
  assert.deepEqual((await inbox.list()).items.map(i => i.id), [item.id])
})

test('only a record item changes an existing memory: a memoryId on any other kind is dropped', async (t) => {
  const updated = []
  const { inbox, created } = setup(t, { updateMemory: async (id) => { updated.push(id); return { id } }, memoryExists: async () => true })
  const { held: [item] } = await inbox.propose([{ ...modelProposal('Ana likes cats'), source: { chatId: 'c', memoryId: 'mem_other' } }])
  assert.deepEqual(item.source, { chatId: 'c' })
  const out = await inbox.approve(item.id)
  assert.equal(out.updated, undefined)
  assert.equal(created.length, 1)
  assert.deepEqual(updated, [])
})

test('a correction is deduped by the version it proposes, not by its text', async (t) => {
  const { inbox } = setup(t, { memoryExists: async () => true, updateMemory: async (id, data) => ({ id, ...data }) })
  const { held: [original] } = await inbox.propose([recordProposal('Same words')])
  await inbox.approve(original.id)
  const edit = (cid) => recordProposal('Same words', { memoryId: 'mem_1', cid }, { previous: { text: 'Same words' } })
  const first = await inbox.propose([edit('bafkreipatch1')])
  assert.equal(first.held.length, 1, 'the approved text does not block a correction that keeps it')
  assert.deepEqual((await inbox.propose([edit('bafkreipatch1')])).skipped.map(s => s.reason), ['duplicate-pending'])
  assert.equal((await inbox.propose([edit('bafkreipatch2')])).held.length, 1)
})

test('a correction keeps what the memory has now, each field clipped like the proposed one', async (t) => {
  const { inbox } = setup(t)
  const previous = { text: 'old', context: 'c'.repeat(1500), category: 'void', tags: ['  x ', 'x', ...Array.from({ length: 30 }, (_, i) => `t${i}`), 'y'.repeat(80)], importance: 7, extra: 'dropped' }
  const { held: [item] } = await inbox.propose([recordProposal('The corrected thought', { memoryId: 'mem_imported', cid: 'bafkreipatch' }, { previous })])
  assert.deepEqual(Object.keys(item.previous).sort(), ['category', 'context', 'importance', 'tags', 'text'])
  assert.equal(item.previous.text, 'old')
  assert.equal(item.previous.context.length, 1000)
  assert.equal(item.previous.category, 'void')
  assert.equal(item.previous.tags.length, 20)
  assert.equal(item.previous.tags[0], 'x')
  assert.equal(item.previous.importance, 1)
  const { held: [bare] } = await inbox.propose([recordProposal('Another correction', { memoryId: 'mem_imported', cid: 'bafkreipatch2' }, { previous: { text: 'old' } })])
  assert.deepEqual(bare.previous, { text: 'old' })
})

test('a correction never collides with a memory whose text spells its dedupe key', async (t) => {
  const { inbox } = setup(t, { memoryExists: async () => true, updateMemory: async (id, data) => ({ id, ...data }) })
  const { held } = await inbox.propose([modelProposal('record-edit:bafkreipatch1')])
  assert.equal(held.length, 1)
  const correction = await inbox.propose([recordProposal('Same words', { memoryId: 'mem_1', cid: 'bafkreipatch1' }, { previous: { text: 'Same words' } })])
  assert.deepEqual(correction.skipped, [])
  assert.equal(correction.held.length, 1)
})

test('a kind\'s check before approving can refuse: the item stays and bulk reports it', async (t) => {
  const { HttpError } = require('../../server/lib/http-error')
  const checked = []
  const { inbox, created } = setup(t, {
    beforeApprove: { model: async (item) => { checked.push(item.id); throw new HttpError(409, 'Not any more') } }
  })
  const { held: [item] } = await inbox.propose([modelProposal('Ana likes cats')])
  await assert.rejects(inbox.approve(item.id), (err) => err.status === 409 && err.message === 'Not any more')
  const bulk = await inbox.bulk({ action: 'approve', ids: [item.id] })
  assert.deepEqual(bulk.failed, [{ id: item.id, status: 409, error: 'Not any more' }])
  assert.deepEqual(checked, [item.id, item.id])
  assert.equal(created.length, 0)
  assert.deepEqual((await inbox.list()).items.map(i => i.id), [item.id])
  assert.doesNotThrow(() => registerApprovalCheck('record', async () => {}))
})

test('dismiss drops the item and keeps a hash tombstone that expires', async (t) => {
  const { inbox, file, clock, notified } = setup(t)
  const { held: [item] } = await inbox.propose([modelProposal('Ana likes cats')])
  const out = await inbox.dismiss(item.id)
  assert.deepEqual(out, { id: item.id, kind: 'model' })
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(stored.items.length, 0)
  assert.deepEqual(stored.tombstones, [{ hash: item.hash, at: '2026-12-01T00:00:00.000Z', outcome: 'dismissed' }])
  assert.ok(!JSON.stringify(stored.tombstones).includes('cats'), 'tombstones keep a hash, not the text')
  assert.deepEqual(notified, [1, 0])

  assert.deepEqual((await inbox.propose([modelProposal('Ana likes cats')])).skipped.map(s => s.reason), ['recently-decided'])
  clock.at += 31 * DAY
  assert.equal((await inbox.propose([modelProposal('Ana likes cats')])).held.length, 1, 'proposable again once the tombstone expires')
  await assert.rejects(inbox.dismiss('inbox_ffffffffffffffff'), (err) => err.status === 404)
})

test('tombstones are capped, newest kept', async (t) => {
  const { inbox, file } = setup(t, { maxTombstones: 3 })
  const { held } = await inbox.propose(['a', 'b', 'c', 'd', 'e'].map(x => modelProposal(x)))
  for (const item of held) await inbox.dismiss(item.id)
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(stored.tombstones.map(tb => tb.hash), held.slice(2).map(i => i.hash))
})

test('bulk approve and dismiss report each item and notify once', async (t) => {
  const { inbox, created, notified } = setup(t)
  const { held } = await inbox.propose([modelProposal('one'), modelProposal('two'), modelProposal('three')])
  notified.length = 0
  const approved = await inbox.bulk({ action: 'approve', ids: [held[0].id, 'inbox_ffffffffffffffff', held[1].id] })
  assert.deepEqual(approved.done.map(d => d.id), [held[0].id, held[1].id])
  assert.deepEqual(approved.failed, [{ id: 'inbox_ffffffffffffffff', status: 404, error: 'Inbox item not found' }])
  assert.equal(created.length, 2)
  const dismissed = await inbox.bulk({ action: 'dismiss', ids: [held[2].id] })
  assert.deepEqual(dismissed.done.map(d => d.id), [held[2].id])
  assert.equal((await inbox.list()).count, 0)
  assert.deepEqual(notified, [1, 0])
})

test('validateBulk checks the action and ids strictly', () => {
  const id = 'inbox_0123456789abcdef'
  assert.deepEqual(validateBulk({ action: 'approve', ids: [id] }), { action: 'approve', ids: [id] })
  for (const body of [
    null,
    { action: 'delete', ids: [id] },
    { action: 'approve', ids: [] },
    { action: 'approve', ids: 'x' },
    { action: 'approve', ids: [id, id] },
    { action: 'dismiss', ids: ['inbox_XYZ'] },
    { action: 'dismiss', ids: ['../../etc'] },
    { action: 'dismiss', ids: Array.from({ length: 101 }, (_, i) => `inbox_${i.toString(16).padStart(16, '0')}`) }
  ]) {
    assert.throws(() => validateBulk(body), (err) => err.status === 400, JSON.stringify(body)?.slice(0, 60))
  }
  assert.equal(isInboxId('inbox_0123456789abcdef'), true)
  assert.equal(isInboxId('inbox_0123456789ABCDEF'), false)
})

test('auto-approve of model memories is off by default and only takes true or false', async (t) => {
  const { inbox } = setup(t)
  assert.deepEqual(await inbox.getSettings(), { autoApproveModel: false })
  assert.deepEqual(await inbox.updateSettings({ autoApproveModel: true }), { autoApproveModel: true })
  assert.deepEqual(await inbox.getSettings(), { autoApproveModel: true })
  await assert.rejects(inbox.updateSettings({ autoApproveModel: 'yes' }), (err) => err.status === 400)
  await assert.rejects(inbox.updateSettings({}), (err) => err.status === 400)
})

test('a hook that fails after creating a memory removes the memory and puts the item back', async (t) => {
  const deleted = []
  const calls = { hook: 0 }
  const { inbox, created } = setup(t, {
    deleteMemory: async (id) => { deleted.push(id) },
    afterCreate: { record: async () => { if (++calls.hook === 1) throw new Error('pointer write failed') } }
  })
  const { held: [item] } = await inbox.propose([recordProposal('Half linked')])
  await assert.rejects(inbox.approve(item.id), /pointer write failed/)
  assert.deepEqual(deleted, ['mem_1'])
  assert.deepEqual((await inbox.list()).items.map((i) => i.id), [item.id])

  // Approving again finishes the work, with one memory
  const out = await inbox.approve(item.id)
  assert.equal(out.memory.id, 'mem_2')
  assert.equal(created.length, 2)
  assert.deepEqual(deleted, ['mem_1'])
  assert.equal((await inbox.list()).count, 0)
})

test('a created memory that cannot be removed after its hook failed keeps the item out of the inbox', async (t) => {
  const { inbox } = setup(t, {
    deleteMemory: async () => { throw new Error('graph down') },
    afterCreate: { record: async () => { throw new Error('pointer write failed') } }
  })
  const { held: [item] } = await inbox.propose([recordProposal('Stuck')])
  await assert.rejects(inbox.approve(item.id), /pointer write failed/)
  assert.equal((await inbox.list()).count, 0, 'approving again cannot make a second memory')
})

test('a hook that fails after a change to an existing memory puts the item back to be approved again', async (t) => {
  const updated = []
  const calls = { hook: 0 }
  const deleted = []
  const { inbox } = setup(t, {
    updateMemory: async (id, data) => { updated.push(id); return { id, ...data } },
    deleteMemory: async (id) => { deleted.push(id) },
    memoryExists: async (id) => id === 'mem_imported',
    afterCreate: { record: async () => { if (++calls.hook === 1) throw new Error('pointer write failed') } }
  })
  const { held: [item] } = await inbox.propose([recordProposal('Corrected', { memoryId: 'mem_imported', cid: 'bafkreipatch' }, { previous: { text: 'old' } })])
  await assert.rejects(inbox.approve(item.id), /pointer write failed/)
  assert.deepEqual(deleted, [], 'an existing memory is never removed')
  assert.equal((await inbox.list()).count, 1)
  assert.equal((await inbox.approve(item.id)).updated, true)
  assert.deepEqual(updated, ['mem_imported', 'mem_imported'])
})

test('an own record item is approved as an ordinary memory of the owner; own is kept only on a record item', async (t) => {
  const { inbox, created } = setup(t)
  const { held: [item, model] } = await inbox.propose([
    recordProposal('My own record', { own: true }),
    { ...modelProposal('Not a record'), source: { chatId: 'c', own: true } }
  ])
  assert.equal(item.source.own, true)
  assert.equal(model.source.own, undefined)
  await inbox.approve(item.id)
  assert.equal(created[0].source, 'manual')
})

test('a proposed id in the prefix reserved for restored records is dropped, so the memory gets a fresh id', async (t) => {
  const { inbox, created, file } = setup(t)
  const reserved = 'mem_rec_bafkreiroot'
  const proposal = (text, id) => ({ kind: 'federation', reason: 'r', source: { sourceServerId: 'void-peer', contentHash: text }, proposed: { id, text } })
  const { held: [item] } = await inbox.propose([proposal('peer memory', reserved)])
  assert.equal(item.proposed.id, undefined)
  await inbox.approve(item.id)
  assert.equal(created[0].id, undefined)

  // An item held before the prefix was reserved has the id in the file; approving it does not use it
  const { held: [old] } = await inbox.propose([proposal('older peer memory', 'fed_peer_1')])
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.items.find((i) => i.id === old.id).proposed.id = reserved
  fs.writeFileSync(file, JSON.stringify(state))
  await inbox.approve(old.id)
  assert.equal(created[1].id, undefined)
})

test('bulk approval saves the memories unembedded and embeds them afterwards in batches; one approval embeds at once', async (t) => {
  const options = []
  let pending = 0
  const { inbox } = setup(t, {
    createMemory: async (data, opts) => { options.push(opts); return { id: `mem_${options.length}`, ...data } },
    embedPending: async () => { pending++ }
  })
  const { held } = await inbox.propose([modelProposal('one'), modelProposal('two'), modelProposal('three')])
  await inbox.approve(held[0].id)
  assert.deepEqual(options, [{ embed: true }])
  assert.equal(pending, 0)

  await inbox.bulk({ action: 'approve', ids: [held[1].id, held[2].id] })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(options.slice(1), [{ embed: false }, { embed: false }])
  assert.equal(pending, 1, 'one batch pass for the whole approval')
})

test('a bulk approval whose embedding pass fails still reports its approvals; a bulk dismissal embeds nothing', async (t) => {
  let pending = 0
  const { inbox } = setup(t, { embedPending: async () => { pending++; throw new Error('model gone') } })
  t.mock.method(console, 'log', () => {})
  const { held } = await inbox.propose([modelProposal('one'), modelProposal('two')])
  const approved = await inbox.bulk({ action: 'approve', ids: [held[0].id] })
  assert.equal(approved.done.length, 1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pending, 1)
  await inbox.bulk({ action: 'dismiss', ids: [held[1].id] })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pending, 1)
})
