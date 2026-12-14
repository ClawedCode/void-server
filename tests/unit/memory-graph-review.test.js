// The graph review queue: nothing the model proposes is written before the owner approves; a pair or name is
// decided once; approving is all or nothing; contradictions resolve by supersession or annotation, never deletion.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createGraphReview } = require('../../server/services/memory-graph-review')

const tmpFile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-review-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'graph-review.json')
}

const setup = (t, overrides = {}) => {
  const writes = []
  const record = (name) => async (args) => { writes.push([name, args]); return { ok: true } }
  let n = 0
  const review = createGraphReview({
    file: tmpFile(t),
    randomId: () => String(++n).padStart(16, '0'),
    entities: {
      findByName: async () => null,
      create: async (fields, opts) => { writes.push(['create', fields, opts]); return { entity: { id: 'ent_000000000001' } } },
      linkMemories: async (id, ids, by) => { writes.push(['link', id, ids, by]); return ids.length }
    },
    links: { supersede: record('supersede'), contradict: record('contradict'), relate: record('relate') },
    describeMemories: async (ids) => new Map(ids.filter(id => id !== 'gone').map(id => [id, { id, content: `text ${id}` }])),
    isAvailable: async () => true,
    log: () => {},
    ...overrides
  })
  return { review, writes }
}

const contradiction = (a = 'm1', b = 'm2', extra = {}) => ({ kind: 'contradiction', origin: 'scan', model: 'Ollama (light)', reason: 'tea vs coffee', a, b, suggestion: 'supersedes', newer: b, ...extra })

test('proposals are held, not written; the same pair is held once and a decided pair never again', async (t) => {
  const { review, writes } = setup(t)
  const first = await review.propose([contradiction(), { kind: 'relation', from: 'm2', to: 'm1', relation: 'supports' }])
  assert.equal(first.held.length, 1)
  assert.deepEqual(first.skipped, [{ index: 1, reason: 'duplicate-pending' }], 'one review per pair, whatever is proposed')
  assert.deepEqual(writes, [])

  await review.dismiss(first.held[0].id)
  const again = await review.propose([contradiction('m2', 'm1')])
  assert.deepEqual(again.skipped, [{ index: 0, reason: 'already-decided' }])
})

test('bad proposals are refused with a reason', async (t) => {
  const { review } = setup(t)
  const { held, skipped } = await review.propose([
    { kind: 'opinion' },
    { kind: 'relation', from: 'm1', to: 'm1', relation: 'supports' },
    { kind: 'relation', from: 'm1', to: 'm2', relation: 'loves' },
    { kind: 'contradiction', a: 'm1', b: 'm2', suggestion: 'maybe' },
    { kind: 'entity', entity: { name: 'Ada' }, memoryIds: [] }
  ])
  assert.equal(held.length, 0)
  assert.deepEqual(skipped.map(s => s.reason), ['invalid-kind', 'invalid-pair', 'invalid-relation', 'invalid-suggestion', 'no-memory'])
})

test('an entity named again adds its memories to the pending item', async (t) => {
  const { review } = setup(t)
  await review.propose([{ kind: 'entity', entity: { name: 'Ada', kind: 'person' }, memoryIds: ['m1'] }])
  const second = await review.propose([{ kind: 'entity', entity: { name: 'ADA', kind: 'person' }, memoryIds: ['m2'] }])
  assert.equal(second.merged, 1)
  const { items } = await review.list()
  assert.deepEqual(items.map(i => i.memoryIds), [['m1', 'm2']])
})

test('a full queue refuses new proposals instead of dropping pending ones', async (t) => {
  const { review } = setup(t, { cap: 1 })
  await review.propose([contradiction('a', 'b')])
  const { skipped } = await review.propose([contradiction('c', 'd')])
  assert.deepEqual(skipped, [{ index: 0, reason: 'queue-full' }])
  assert.equal((await review.list()).count, 1)
})

test('a contradiction resolves by supersession (either way) or by annotation; never a delete', async (t) => {
  const { review, writes } = setup(t)
  const { held } = await review.propose([contradiction('m1', 'm2'), contradiction('m3', 'm4'), contradiction('m5', 'm6')])
  await assert.rejects(review.approve(held[0].id, {}), (err) => err.status === 400 && /resolution/.test(err.message))
  await assert.rejects(review.approve(held[0].id, { resolution: 'supersede', newerId: 'm9' }), /one of the two memories/)

  const done = await review.approve(held[0].id, { resolution: 'supersede' })
  assert.equal(done.resolution, 'supersede')
  await review.approve(held[1].id, { resolution: 'supersede', newerId: 'm3', note: 'the older one was right' })
  await review.approve(held[2].id, { resolution: 'both-stand', note: 'both true at the time' })
  assert.deepEqual(writes, [
    ['supersede', { newerId: 'm2', olderId: 'm1', note: null, by: 'model', reason: 'tea vs coffee' }],
    ['supersede', { newerId: 'm3', olderId: 'm4', note: 'the older one was right', by: 'model', reason: 'tea vs coffee' }],
    ['contradict', { aId: 'm5', bId: 'm6', note: 'both true at the time', by: 'model', reason: 'tea vs coffee' }]
  ])
  assert.equal((await review.list()).count, 0)
})

test('approving an entity creates it as the model\'s (with the owner\'s edits) or links the one that exists', async (t) => {
  const { review, writes } = setup(t)
  const { held } = await review.propose([{ kind: 'entity', entity: { name: 'Ada', kind: 'person' }, memoryIds: ['m1', 'm2'] }])
  await assert.rejects(review.approve(held[0].id, { kind: 'alien' }), /kind must be one of/)
  const done = await review.approve(held[0].id, { aliases: ['Ada L'] })
  assert.deepEqual(done.applied, { entityId: 'ent_000000000001', created: true, linked: 2 })
  assert.deepEqual(writes, [
    ['create', { name: 'Ada', kind: 'person', aliases: ['Ada L'] }, { source: 'model' }],
    ['link', 'ent_000000000001', ['m1', 'm2'], 'model']
  ])

  const existing = setup(t, { entities: { findByName: async () => 'ent_00000000000f', linkMemories: async () => 1, create: async () => assert.fail('not created twice') } })
  const item = (await existing.review.propose([{ kind: 'entity', entity: { name: 'Loom' }, memoryIds: ['m3'] }])).held[0]
  assert.deepEqual((await existing.review.approve(item.id)).applied, { entityId: 'ent_00000000000f', created: false, linked: 1 })
})

test('a failed write puts the item back, so approving again finishes the work', async (t) => {
  let fail = true
  const { review } = setup(t, {
    links: { relate: async () => { if (fail) throw new Error('graph hiccup'); return { ok: true } } }
  })
  const { held } = await review.propose([{ kind: 'relation', from: 'm1', to: 'm2', relation: 'elaborates' }])
  await assert.rejects(review.approve(held[0].id), /graph hiccup/)
  assert.equal((await review.list()).count, 1)
  fail = false
  await review.approve(held[0].id)
  assert.equal((await review.list()).count, 0)
  await assert.rejects(review.approve(held[0].id), (err) => err.status === 404)
})

test('the list carries the memories as they are now; one that is gone makes its item stale', async (t) => {
  const { review } = setup(t)
  await review.propose([contradiction('m1', 'gone')])
  const listed = await review.list()
  assert.equal(listed.items[0].stale, true)
  assert.deepEqual(Object.keys(listed.memories), ['m1'])

  const down = setup(t, { isAvailable: async () => false })
  await down.review.propose([contradiction('m1', 'gone')])
  const offline = await down.review.list()
  assert.equal(offline.graph, false)
  assert.equal(offline.items[0].stale, undefined, 'nothing is called stale while the graph is down')
  await assert.rejects(down.review.approve(offline.items[0].id, { resolution: 'both-stand' }), (err) => err.status === 503)
})

test('judged pairs are remembered apart from decisions, so they never push an owner decision out', async (t) => {
  const { review } = setup(t, { maxTombstones: 2, maxJudged: 3 })
  const held = (await review.propose([contradiction('m1', 'm2')])).held[0]
  await review.dismiss(held.id)
  const pending = (await review.propose([contradiction('m3', 'm4')])).held[0]

  // Already decided or pending pairs are left as they are; the rest are recorded once
  assert.equal(await review.remember(['pair:m1|m2', pending.hash, 'pair:a|b', 'pair:a|b', 'pair:c|d']), 2)
  for (const hash of ['pair:e|f', 'pair:g|h']) await review.remember([hash])
  const known = await review.knownHashes()
  assert.ok(known.has('pair:m1|m2'), 'the owner decision is kept, however many pairs were judged')
  assert.ok(known.has(pending.hash))
  assert.ok(!known.has('pair:a|b'), 'judged pairs are capped on their own')
  for (const hash of ['pair:c|d', 'pair:e|f', 'pair:g|h']) assert.ok(known.has(hash))

  // A judged pair is not an owner decision: a later proposal about it is still held
  assert.equal((await review.propose([contradiction('e', 'f')])).held.length, 1)
  assert.equal((await review.list()).count, 2)
})
