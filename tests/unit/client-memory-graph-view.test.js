// client/src/components/memories/graphView.js: labels and summaries behind the History tab, the graph review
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
  assert.equal(linkMaker('plugin'), 'by a plugin, on your request')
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
  assert.equal(reviewTitle({ kind: 'peer-revoked', origin: 'peer' }), 'The sender revoked this')
  assert.deepEqual(contradictionPair({ a: 'm1', b: 'm2', newer: 'm2' }), { newer: 'm2', older: 'm1', peerOverOwn: false })
  assert.deepEqual(contradictionPair({ a: 'm1', b: 'm2', newer: 'm1' }), { newer: 'm1', older: 'm2', peerOverOwn: false })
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

test('a memory from someone else is dated by when it was received, and never replaces the owner\'s by default', async () => {
  const { contradictionPair, isImported, importedLabel, learnedAt } = await load()
  const own = { id: 'own', source: 'manual', timestamp: '2026-03-01T00:00:00Z' }
  const peer = { id: 'peer', source: 'federation', timestamp: '2099-01-01T00:00:00Z', receivedAt: '2026-02-01T00:00:00Z' }
  assert.equal(isImported(peer), true)
  assert.equal(isImported(own), false)
  assert.equal(importedLabel({ source: 'record' }), 'from a record')
  assert.equal(importedLabel({ source: 'web' }), 'from the web')
  assert.equal(importedLabel({ source: 'calendar-import' }), 'from a calendar file')
  assert.equal(importedLabel({ source: 'calendar' }), null)
  assert.equal(learnedAt(peer), Date.parse('2026-02-01T00:00:00Z'), 'the date it carries is the sender\'s claim')
  assert.equal(learnedAt({ ...peer, receivedAt: undefined }), 0)

  // The proposer said the peer memory (dated 2099) is newer; it was received before the owner wrote theirs
  const item = { a: 'own', b: 'peer', newer: 'peer' }
  assert.deepEqual(contradictionPair(item, { own, peer }), { newer: 'own', older: 'peer', peerOverOwn: false })
  // Received after: newer, but replacing the owner's memory is flagged so the UI asks for an explicit choice
  const later = { ...peer, receivedAt: '2026-04-01T00:00:00Z' }
  assert.deepEqual(contradictionPair(item, { own, peer: later }), { newer: 'peer', older: 'own', peerOverOwn: true })
  // Two imports, or an own memory replacing an import: no flag
  assert.equal(contradictionPair(item, { own: { ...later, id: 'own' }, peer: later }).peerOverOwn, false)
})

test('a peer\'s supersession keeps the peer\'s order and says where it came from (#362)', async () => {
  const { contradictionPair, reviewTitle, reviewOriginLabel, linkMaker } = await load()
  const item = { a: 'fed_peer_1', b: 'fed_peer_2', newer: 'fed_peer_2', origin: 'peer', peer: 'void-peer', suggestion: 'supersedes', kind: 'contradiction' }
  // Received in the other order: the peer's word decides which of its own memories is newer
  const memories = {
    fed_peer_1: { source: 'federation', receivedAt: '2026-03-02T00:00:00Z' },
    fed_peer_2: { source: 'federation', receivedAt: '2026-03-01T00:00:00Z' }
  }
  assert.deepEqual(contradictionPair(item, memories), { newer: 'fed_peer_2', older: 'fed_peer_1', peerOverOwn: false })
  assert.equal(reviewTitle(item), 'A peer replaced one of its memories with a newer one')
  assert.equal(reviewOriginLabel('peer'), 'from a federation peer')
  assert.equal(linkMaker('peer'), 'from a federation peer, approved by you')
})
