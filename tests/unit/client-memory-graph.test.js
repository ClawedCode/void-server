// client/src/components/memories/graphView.js: labels and summaries behind the Timeline tab, the graph review
// in the Inbox and the links in the memory editor.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/graphView.js')

test('a link reads from the memory being viewed', async () => {
  const { linkLabel, linkMaker } = await load()
  assert.equal(linkLabel({ type: 'SUPERSEDES', direction: 'out' }), 'Supersedes')
  assert.equal(linkLabel({ type: 'SUPERSEDES', direction: 'in' }), 'Superseded by')
  assert.equal(linkLabel({ type: 'CONTRADICTS', direction: 'in' }), 'Contradicts')
  assert.equal(linkLabel({ type: 'RELATES_TO', direction: 'in', kind: 'supports' }), 'Supported by')
  assert.equal(linkLabel({ type: 'RELATES_TO', direction: 'out', kind: 'elaborates' }), 'Elaborates on')
  assert.equal(linkLabel({ type: 'RELATES_TO', direction: 'out', kind: null }), 'Related to')
  assert.match(linkMaker('model'), /local model, approved by you/)
  assert.equal(linkMaker(undefined), 'earlier link')
})

test('revoked links are history, apart from the current ones', async () => {
  const { splitLinks } = await load()
  const { active, revoked } = splitLinks([{ id: 1 }, { id: 2, revokedAt: '2026-01-01' }])
  assert.deepEqual([active.map(l => l.id), revoked.map(l => l.id)], [[1], [2]])
})

test('review items say what they propose; a contradiction pair is ordered newer first', async () => {
  const { reviewTitle, contradictionPair, reviewOriginLabel } = await load()
  assert.equal(reviewTitle({ kind: 'entity', entity: { name: 'Ada', kind: 'person' } }), 'New person: Ada')
  assert.equal(reviewTitle({ kind: 'relation', relation: 'supports' }), 'One memory supports another')
  assert.equal(reviewTitle({ kind: 'contradiction', suggestion: 'supersedes' }), 'A newer memory may replace an older one')
  assert.equal(reviewTitle({ kind: 'contradiction', suggestion: 'contradicts' }), 'Two memories may contradict each other')
  assert.deepEqual(contradictionPair({ a: 'm1', b: 'm2', newer: 'm2' }), { newer: 'm2', older: 'm1' })
  assert.deepEqual(contradictionPair({ a: 'm1', b: 'm2', newer: 'm1' }), { newer: 'm1', older: 'm2' })
  assert.equal(reviewOriginLabel('scan'), 'contradiction scan')
})

test('a timeline answers in one sentence', async () => {
  const { timelineSummary, dayOf } = await load()
  assert.equal(timelineSummary({ count: 0 }), 'Nothing in memory matches that yet.')
  assert.equal(timelineSummary({ count: 1, first: { timestamp: '2025-03-01T10:00:00Z' }, latest: { timestamp: '2025-03-01T10:00:00Z' } }), 'First recorded on 2025-03-01 (1 memory).')
  assert.equal(
    timelineSummary({ count: 3, first: { timestamp: '2024-01-02T00:00:00Z' }, latest: { timestamp: '2026-05-06T00:00:00Z' } }),
    'First recorded on 2024-01-02, most recently on 2026-05-06 (3 memories).'
  )
  assert.equal(dayOf(null), 'unknown date')
})

test('scan progress and aliases', async () => {
  const { scanPercent, parseAliases } = await load()
  assert.equal(scanPercent({ total: 0 }), null)
  assert.equal(scanPercent({ total: 3, processed: 1 }), 33)
  assert.deepEqual(parseAliases(' Ada L,  ada  lovelace , ,Ada L'), ['Ada L', 'ada lovelace'])
})
