// client/src/lib/federationOverview.js: the peer constellation layout, token amounts, tier progress and
// the wording of the Federation Overview tab.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/federationOverview.js')

const peer = (serverId, trustLevel, extra = {}) => ({ serverId, trustLevel, reach: 'direct', online: true, healthScore: 1, band: 'healthy', ...extra })

test('constellation: peers sit on their trust ring, inside the view, the most trusted closest', async () => {
  const { constellationLayout } = await load()
  const peers = [peer('void-a', 'trusted'), peer('void-b', 'verified'), peer('void-c', 'seen'), peer('void-d', 'unknown')]
  const size = 320
  const { center, rings, nodes, hidden } = constellationLayout(peers, { size })

  assert.equal(center, 160)
  assert.equal(hidden, 0)
  assert.deepEqual(rings.map(r => r.count), [2, 1, 1])
  assert.ok(rings[0].radius < rings[1].radius && rings[1].radius < rings[2].radius)
  assert.deepEqual(nodes.map(n => [n.peer.serverId, n.ring]), [['void-a', 'inner'], ['void-b', 'inner'], ['void-c', 'middle'], ['void-d', 'outer']])
  for (const node of nodes) {
    const ring = rings.find(r => r.id === node.ring)
    const distance = Math.hypot(node.x - center, node.y - center)
    assert.ok(Math.abs(distance - ring.radius) < 0.2, `${node.peer.serverId} on its ring`)
    assert.ok(node.x > 0 && node.x < size && node.y > 0 && node.y < size)
  }
  // Two peers on one ring are spread out, not stacked
  assert.ok(Math.hypot(nodes[0].x - nodes[1].x, nodes[0].y - nodes[1].y) > 10)
})

test('constellation: a full ring draws its healthiest peers and counts the rest', async () => {
  const { constellationLayout, RING_CAPACITY } = await load()
  const many = Array.from({ length: RING_CAPACITY[2] + 5 }, (_, i) => peer(`void-u${i}`, 'unknown'))
  const { nodes, hidden } = constellationLayout(many)
  assert.equal(nodes.length, RING_CAPACITY[2])
  assert.equal(hidden, 5)
  assert.equal(nodes[0].peer.serverId, 'void-u0') // the server's order (healthiest first) is kept
  assert.deepEqual(constellationLayout([]).nodes, [])
  assert.deepEqual(constellationLayout(undefined).nodes, [])
})

test('token amounts read short', async () => {
  const { formatTokens } = await load()
  assert.equal(formatTokens(950), '950')
  assert.equal(formatTokens(12_500), '12.5K')
  assert.equal(formatTokens(2_000_000), '2M')
  assert.equal(formatTokens(1_234_567), '1.23M')
  assert.equal(formatTokens(250_000_000_000), '250B')
  assert.equal(formatTokens(0.5), '0.5')
  assert.equal(formatTokens(null), '—')
})

test('tier progress runs from the current tier to the next', async () => {
  const { tierProgress } = await load()
  const tiers = { INITIATE: 0, SEEKER: 100000, DISCIPLE: 500000 }
  assert.equal(tierProgress({ balance: 300000, tier: 'SEEKER', tiers, nextTier: { threshold: 500000 } }), 50)
  assert.equal(tierProgress({ balance: 0, tier: 'INITIATE', tiers, nextTier: { threshold: 100000 } }), 0)
  assert.equal(tierProgress({ balance: 900000, tier: 'DISCIPLE', tiers, nextTier: null }), 100)
  assert.equal(tierProgress({ balance: null, tier: 'INITIATE', tiers, nextTier: { threshold: 100000 } }), 0)
})

test('health, presence and sync wording', async () => {
  const { percent, healthTone, presenceText, isUnreachable, mirrorResultText, constellationSummary } = await load()
  assert.equal(percent(0.926), '93%')
  assert.equal(percent(null), '—')
  assert.equal(healthTone(0.9), 'success')
  assert.equal(healthTone(0.5), 'warning')
  assert.equal(healthTone(0.1), 'error')
  assert.equal(healthTone(null), 'primary')
  assert.equal(presenceText(peer('x', 'seen', { reach: 'relay', online: false })), 'relay only · offline')
  assert.equal(presenceText(peer('x', 'seen', { reach: 'relay', online: true })), 'relay only · online')
  assert.equal(presenceText(peer('x', 'seen', { reach: 'relay', online: null })), 'relay only')
  assert.equal(presenceText(peer('x', 'seen', { online: true })), 'direct · also on the relay')
  assert.equal(presenceText(peer('x', 'seen', { online: false })), 'direct')
  assert.equal(isUnreachable(peer('x', 'seen', { reach: 'relay', online: false })), true)
  assert.equal(isUnreachable(peer('x', 'seen', { online: false })), false)
  assert.equal(isUnreachable(peer('x', 'seen', { reach: 'relay', online: null })), false)
  assert.equal(mirrorResultText(null), null)
  assert.equal(mirrorResultText({ lastRun: 'x', result: 'ok', stored: 3 }), '3 stored')
  assert.equal(mirrorResultText({ lastRun: 'x', result: 'error' }), 'failed')
  assert.equal(constellationSummary([], {}), 'No peers yet')
  assert.equal(
    constellationSummary([peer('a', 'seen')], { online: 1, bands: { healthy: 1, degraded: 0, failing: 0 } }),
    '1 peer, 1 online, 1 healthy, 0 degraded, 0 failing'
  )
})

test('every attention code and token reason the server sends has words', async () => {
  const { ATTENTION_TEXT, TOKEN_REASONS, SYNC_REASONS, GATE_LABELS } = await load()
  for (const code of ['reverify', 'failing', 'mirror-failed']) assert.ok(ATTENTION_TEXT[code], code)
  for (const reason of ['no-wallet', 'lookup-failed']) assert.ok(TOKEN_REASONS[reason], reason)
  for (const reason of ['neo4j-unavailable', 'read-failed']) assert.ok(SYNC_REASONS[reason], reason)
  const { getConfig } = require('../../server/services/federation/token-gate-service')
  for (const feature of Object.keys(getConfig().features)) assert.ok(GATE_LABELS[feature], feature)
})

test('a peer label is text: an object or blank name falls back to the server ID, a long one is cut', async () => {
  const { peerLabel } = await load()
  assert.equal(peerLabel({ serverId: 'void-a', customName: 'Alpha' }), 'Alpha')
  assert.equal(peerLabel({ serverId: 'void-a', customName: { evil: true } }), 'void-a')
  assert.equal(peerLabel({ serverId: 'void-a', customName: '   ' }), 'void-a')
  assert.equal(peerLabel({ serverId: 'void-a', name: 'From overview' }), 'From overview')
  assert.equal(peerLabel({ serverId: 'void-a', customName: 'x'.repeat(200) }).length, 64)
  assert.equal(peerLabel(undefined), '')
})

test('a sync that could not be read says unavailable, not never', async () => {
  const { syncWhen } = await load()
  const at = e => `at ${e.lastSync}`
  assert.equal(syncWhen(false, null, at), 'unavailable')
  assert.equal(syncWhen(false, { lastSync: 'x' }, at), 'unavailable')
  assert.equal(syncWhen(true, null, at), 'never')
  assert.equal(syncWhen(true, { lastSync: 'x' }, at), 'at x')
})
