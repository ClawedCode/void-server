// One authoritative peer store. Peers, trust and health live in FederationService
// (data/federation/peers.json); the FederationPeer nodes in Neo4j are a copy that PeerService keeps in
// step. These tests prove the two never disagree about a peer's trust after any operation, with Neo4j
// up, down or failing, and that a block survives every automatic path, a removal and a restart.
// Neo4j is a fake here (the three calls PeerService makes on the nodes); nothing real is contacted,
// also when this file is run on its own.
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
// Its own data dir, whatever the runner set: these tests write and delete peers.json
const DATA = tmpDir('peer-store-')
process.env.VOID_DATA_DIR = DATA

const test = require('node:test')
const assert = require('node:assert/strict')
const { FederationService, mergeTrust } = require('../../server/services/federation/federation-service')
const { PeerService } = require('../../server/services/federation/peer-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
const migration = require('../../scripts/migrations/011-reset-legacy-verified-peers')

// New peers raise an owner notification; nothing is stored here
require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

// Stands in for the FederationPeer nodes in Neo4j: can be unreachable, and can fail a number of writes.
const fakeGraph = () => {
  const graph = { up: true, failWrites: 0, nodes: new Map() }
  graph.attach = (peerService) => Object.assign(peerService, {
    isNeo4jAvailable: async () => graph.up,
    readNodes: async () => [...graph.nodes.values()].map(node => ({ ...node })),
    writeNode: async (peer) => {
      if (graph.failWrites > 0) {
        graph.failWrites--
        throw new Error('write failed')
      }
      graph.nodes.set(peer.serverId, { ...structuredClone(peer), mirrored: true })
    },
    deleteNode: async (serverId) => { graph.nodes.delete(serverId) }
  })
  return graph
}

// A fresh data dir and graph, with the services' logging muted.
const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  fs.rmSync(path.join(DATA, 'federation'), { recursive: true, force: true })
  return fakeGraph()
}

// One server run: a federation service loaded from peers.json, copying its peers to the graph.
const boot = (graph) => {
  const peerService = graph.attach(new PeerService())
  const federation = new FederationService()
  federation.identity = { serverId: 'void-local' }
  federation.loadPeers()
  federation.mirrorPeer = (serverId) => peerService.mirror(federation, serverId)
  peerService.federationService = federation
  return { federation, peerService, settled: () => peerService.flush(federation) }
}

const manifest = (serverId, extra = {}) => ({ serverId, publicKey: `pk-${serverId}`, version: '0.18.0', capabilities: ['memory'], ...extra })
const endpoint = (serverId) => `https://${serverId}.example`
const add = (federation, serverId, local) => federation.addPeer(manifest(serverId), endpoint(serverId), local)

const trustByPeer = (peers) => Object.fromEntries([...peers].map(peer => [peer.serverId, peer.trustLevel]))

// Once the queued copies are done, Neo4j holds exactly the peers of the store, at the same trust.
const assertStoresAgree = async ({ federation, settled }, graph, expected) => {
  await settled()
  assert.deepEqual(trustByPeer(graph.nodes.values()), trustByPeer(federation.getAllPeers()))
  if (expected) assert.deepEqual(trustByPeer(federation.getAllPeers()), expected)
}

test('mergeTrust: automatic paths raise trust, never lower it, and never touch a block', () => {
  assert.equal(mergeTrust(undefined, undefined), 'unknown')
  assert.equal(mergeTrust('unknown', 'seen'), 'seen')
  assert.equal(mergeTrust('seen', 'verified'), 'verified')
  assert.equal(mergeTrust('verified', 'seen'), 'verified')
  assert.equal(mergeTrust('trusted', 'verified'), 'trusted')
  assert.equal(mergeTrust('trusted', 'no-such-level'), 'trusted')
  for (const level of [undefined, 'unknown', 'seen', 'verified', 'trusted', 'blocked']) {
    assert.equal(mergeTrust('blocked', level), 'blocked', `blocked + ${level}`)
    assert.equal(mergeTrust(level, 'blocked'), 'blocked', `${level} + blocked`)
  }
})

test('a blocked peer stays blocked in both stores on every automatic path', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation, peerService } = run
  add(federation, 'void-bad')
  federation.setTrustLevel('void-bad', 'trusted')
  add(federation, 'void-good')
  await assertStoresAgree(run, graph, { 'void-bad': 'trusted', 'void-good': 'unknown' })

  assert.equal(federation.blockPeer('void-bad', 'spam').trustLevel, 'blocked')
  await assertStoresAgree(run, graph, { 'void-bad': 'blocked', 'void-good': 'unknown' })
  assert.equal(graph.nodes.get('void-bad').blockReason, 'spam')

  t.mock.method(global, 'fetch', async () => assert.fail('a blocked peer is not contacted for verification'))
  peerService.pingPeer = async (target) => {
    assert.notEqual(target, endpoint('void-bad'), 'a blocked peer is not health-checked')
    return true
  }
  const automaticPaths = {
    'a manifest seen again (peer list, DHT)': () => add(federation, 'void-bad'),
    'a manifest that claims trust': () => federation.addPeer(manifest('void-bad', { trustLevel: 'trusted' }), endpoint('void-bad')),
    'bootstrap configuration (trusted, protected)': () => add(federation, 'void-bad', { trustLevel: 'trusted', isProtected: true }),
    'a relay join': () => federation.addPeer(manifest('void-bad'), 'relay://void-bad', { trustLevel: 'seen' }),
    'challenge-response verification': () => federation.raiseTrust('void-bad', 'verified'),
    'outbound verification': async () => assert.deepEqual(await federation.verifyPeer('void-bad'), { success: false, error: 'Peer is blocked: unblock it first' }),
    'a healthy ping': () => federation.updatePeerHealth('void-bad', true, 12),
    'a failed check': () => federation.updatePeerHealth('void-bad', false),
    'the health check job': () => peerService.runHealthChecks(),
    'a manual sync to Neo4j': () => peerService.reconcile(federation),
    'the owner picking a trust level without unblocking': () => assert.equal(federation.setTrustLevel('void-bad', 'trusted'), null)
  }
  for (const [name, path] of Object.entries(automaticPaths)) {
    await path()
    assert.equal(federation.getPeer('void-bad').trustLevel, 'blocked', name)
    await run.settled()
    assert.equal(graph.nodes.get('void-bad').trustLevel, 'blocked', `${name} (Neo4j)`)
  }
  await assertStoresAgree(run, graph)

  // A restart reads the block back from peers.json
  const restarted = boot(graph)
  assert.equal(restarted.federation.getPeer('void-bad').trustLevel, 'blocked')
  add(restarted.federation, 'void-bad', { trustLevel: 'trusted' })
  await assertStoresAgree(restarted, graph, { 'void-bad': 'blocked', 'void-good': 'unknown' })
})

test('only the owner unblocking lifts a block, and the peer starts again at unknown', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation } = run
  add(federation, 'void-bad')
  federation.setTrustLevel('void-bad', 'trusted')
  federation.blockPeer('void-bad', 'spam')

  const peer = federation.unblockPeer('void-bad')
  assert.equal(peer.trustLevel, 'unknown')
  assert.equal(peer.blockedAt, undefined)
  assert.equal(peer.blockReason, undefined)
  await assertStoresAgree(run, graph, { 'void-bad': 'unknown' })
  assert.equal(graph.nodes.get('void-bad').blockReason, undefined)

  // From here on trust can be earned and set again
  assert.equal(federation.raiseTrust('void-bad', 'verified').trustLevel, 'verified')
  assert.equal(federation.setTrustLevel('void-bad', 'trusted').trustLevel, 'trusted')
  // Unblocking a peer that is not blocked changes nothing
  assert.equal(federation.unblockPeer('void-bad').trustLevel, 'trusted')
  assert.equal(federation.unblockPeer('void-nobody'), null)
  // The trust route can block too
  assert.equal(federation.setTrustLevel('void-bad', 'blocked').trustLevel, 'blocked')
  assert.equal(federation.setTrustLevel('void-bad', 'no-such-level'), null)
  await assertStoresAgree(run, graph, { 'void-bad': 'blocked' })
})

test('verification and discovery raise trust but never lower what the owner set', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation } = run
  assert.equal(add(federation, 'void-peer', { trustLevel: 'seen' }).trustLevel, 'seen')
  assert.equal(federation.raiseTrust('void-peer', 'verified').trustLevel, 'verified')
  assert.ok(federation.getPeer('void-peer').verifiedAt)
  assert.equal(add(federation, 'void-peer', { trustLevel: 'seen' }).trustLevel, 'verified')
  assert.ok(federation.getPeer('void-peer').verifiedAt, 'seeing the peer again keeps when it was verified')

  federation.setTrustLevel('void-peer', 'trusted')
  assert.equal(federation.raiseTrust('void-peer', 'verified').trustLevel, 'trusted')
  // The owner can lower it
  assert.equal(federation.setTrustLevel('void-peer', 'unknown').trustLevel, 'unknown')
  assert.equal(federation.raiseTrust('void-nobody', 'verified'), null)
  await assertStoresAgree(run, graph, { 'void-peer': 'unknown' })
})

test('a peer removed while blocked is still blocked when it comes back, also after a restart', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  add(run.federation, 'void-bad')
  run.federation.blockPeer('void-bad', 'spam')
  assert.equal(run.federation.removePeer('void-bad'), true)
  assert.equal(run.federation.removePeer('void-bad'), false)
  await assertStoresAgree(run, graph, {})

  const restarted = boot(graph)
  const back = restarted.federation.addPeer(manifest('void-bad'), 'relay://void-bad', { trustLevel: 'seen' })
  assert.equal(back.trustLevel, 'blocked')
  assert.equal(back.blockReason, 'spam')
  await assertStoresAgree(restarted, graph, { 'void-bad': 'blocked' })

  // Removed again, then unblocked by the owner while it is away: it returns as any new peer
  restarted.federation.removePeer('void-bad')
  assert.deepEqual(restarted.federation.unblockPeer('void-bad'), { serverId: 'void-bad', trustLevel: 'unknown' })
  const again = boot(graph)
  assert.equal(add(again.federation, 'void-bad').trustLevel, 'unknown')
  await assertStoresAgree(again, graph, { 'void-bad': 'unknown' })
})

test('a new identity at a blocked peer\'s endpoint does not erase the block', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation } = run
  federation.addPeer(manifest('void-old'), 'https://shared.example')
  federation.blockPeer('void-old')
  // Another server's word that void-new is at that endpoint removes nobody
  federation.addPeer(manifest('void-new'), 'https://shared.example')
  await assertStoresAgree(run, graph, { 'void-old': 'blocked', 'void-new': 'unknown' })
  // The owner adds the endpoint and void-new answers there
  federation.addPeer(manifest('void-new'), 'https://shared.example', { byOwner: true })
  await assertStoresAgree(run, graph, { 'void-new': 'unknown' })

  // Discovery brings the old identity back: still blocked, and it does not push void-new out
  assert.equal(federation.addPeer(manifest('void-old'), 'https://shared.example').trustLevel, 'blocked')
  await assertStoresAgree(run, graph, { 'void-old': 'blocked', 'void-new': 'unknown' })
})

test('one health score: every caller moves it by the same steps, in both stores, and never moves trust', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation, peerService } = run
  add(federation, 'void-up')
  add(federation, 'void-down')
  add(federation, 'void-bad')
  federation.setTrustLevel('void-up', 'verified')
  federation.blockPeer('void-bad')

  const pinged = []
  peerService.pingPeer = async (target) => {
    pinged.push(target)
    return target === endpoint('void-up')
  }
  await peerService.runHealthChecks()
  await peerService.runHealthChecks()
  assert.deepEqual([...new Set(pinged)].sort(), [endpoint('void-down'), endpoint('void-up')])

  const down = federation.getPeer('void-down')
  assert.equal(down.healthScore, 0.8)
  assert.equal(down.failedChecks, 2)
  assert.equal(federation.getPeer('void-up').healthScore, 1)
  assert.equal(federation.getPeer('void-bad').healthScore, 1, 'a blocked peer is not checked')

  // The ping route, a sent message and a relay departure use the same method and steps
  federation.updatePeerHealth('void-down', true)
  assert.equal(federation.getPeer('void-down').healthScore, 0.85)
  assert.equal(federation.getPeer('void-down').failedChecks, 0)
  assert.equal(federation.updatePeerHealth('void-nobody', true), undefined)

  await assertStoresAgree(run, graph, { 'void-up': 'verified', 'void-down': 'unknown', 'void-bad': 'blocked' })
  for (const peer of federation.getAllPeers()) {
    const node = graph.nodes.get(peer.serverId)
    assert.equal(node.healthScore, peer.healthScore, peer.serverId)
    assert.equal(node.failedChecks, peer.failedChecks, peer.serverId)
  }
  assert.deepEqual(federation.listPeers().map(peer => peer.serverId), ['void-up', 'void-down'])
  assert.deepEqual(federation.listPeers({ minHealthScore: 0.9 }).map(peer => peer.serverId), ['void-up'])
  assert.deepEqual(federation.listPeers({ includeBlocked: true }).length, 3)
})

test('with Neo4j down the store still decides, and the copy catches up when Neo4j is back', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation, peerService } = run
  for (const id of ['void-a', 'void-b', 'void-c']) add(federation, id)
  federation.setTrustLevel('void-a', 'trusted')
  federation.setTrustLevel('void-b', 'verified')
  federation.blockPeer('void-c')
  await assertStoresAgree(run, graph, { 'void-a': 'trusted', 'void-b': 'verified', 'void-c': 'blocked' })

  graph.up = false
  federation.blockPeer('void-a')
  federation.unblockPeer('void-c')
  federation.removePeer('void-b')
  add(federation, 'void-d', { trustLevel: 'seen' })
  assert.equal(await peerService.reconcile(federation), false)
  // The authoritative store answers at once; Neo4j still has the old picture
  assert.deepEqual(trustByPeer(federation.getAllPeers()), { 'void-a': 'blocked', 'void-c': 'unknown', 'void-d': 'seen' })
  assert.deepEqual(trustByPeer(graph.nodes.values()), { 'void-a': 'trusted', 'void-b': 'verified', 'void-c': 'blocked' })

  // Automatic paths while it is down do not help the blocked peer either
  add(federation, 'void-a', { trustLevel: 'trusted' })
  federation.raiseTrust('void-a', 'verified')

  graph.up = true
  await assertStoresAgree(run, graph, { 'void-a': 'blocked', 'void-c': 'unknown', 'void-d': 'seen' })

  // Down across a restart: the block is in peers.json, and the first copy after it is a full reconcile
  graph.up = false
  federation.blockPeer('void-d')
  const restarted = boot(graph)
  assert.equal(restarted.federation.getPeer('void-d').trustLevel, 'blocked')
  graph.up = true
  await assertStoresAgree(restarted, graph, { 'void-a': 'blocked', 'void-c': 'unknown', 'void-d': 'blocked' })
})

test('a failed Neo4j write is repaired by the next copy', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  const { federation, peerService } = run
  add(federation, 'void-a')
  add(federation, 'void-b')
  await assertStoresAgree(run, graph)

  graph.failWrites = 1
  federation.blockPeer('void-a')
  await peerService.mirrorQueue
  assert.equal(graph.nodes.get('void-a').trustLevel, 'unknown', 'the write failed')

  // Any later change, even to another peer, reconciles the whole copy
  federation.updatePeerHealth('void-b', true)
  await assertStoresAgree(run, graph, { 'void-a': 'blocked', 'void-b': 'unknown' })
})

test('blocks and peers that only Neo4j had before this store became authoritative are taken in once', async (t) => {
  const graph = fresh(t)
  const first = boot(graph)
  for (const id of ['void-blocked', 'void-seen', 'void-same']) add(first.federation, id)
  first.federation.setTrustLevel('void-blocked', 'verified')
  first.federation.setTrustLevel('void-same', 'trusted')
  first.federation.savePeers()

  // What an earlier version left in Neo4j: nodes the mirror did not write
  const legacy = (serverId, trustLevel, extra = {}) => graph.nodes.set(serverId, { ...manifest(serverId), endpoint: endpoint(serverId), trustLevel, ...extra })
  graph.nodes.clear()
  legacy('void-blocked', 'blocked', { blockedAt: '2026-01-01T00:00:00Z', blockReason: 'spam' }) // blocked in the UI: Neo4j only
  legacy('void-seen', 'seen')        // seen on the relay: recorded in Neo4j only
  legacy('void-same', 'verified')    // a stale copy: the store had the newer, higher level
  legacy('void-only', 'blocked')     // a peer the store never had

  const run = boot(graph)
  assert.equal(run.federation.getPeer('void-blocked').trustLevel, 'verified', 'before the first reconcile')
  await assertStoresAgree(run, graph, { 'void-blocked': 'blocked', 'void-seen': 'seen', 'void-same': 'trusted', 'void-only': 'blocked' })
  assert.equal(run.federation.getPeer('void-blocked').blockReason, 'spam')
  assert.equal(run.federation.getPeer('void-only').endpoint, endpoint('void-only'))
  assert.ok([...graph.nodes.values()].every(node => node.mirrored))

  // Taken in for good: it is in peers.json after a restart
  const restarted = boot(graph)
  assert.equal(restarted.federation.getPeer('void-blocked').trustLevel, 'blocked')

  // From now on the store wins: a node changed behind its back is put right, an unblock sticks
  graph.nodes.get('void-blocked').trustLevel = 'trusted'
  graph.nodes.get('void-only').trustLevel = 'trusted'
  restarted.federation.unblockPeer('void-only')
  await restarted.peerService.reconcile(restarted.federation)
  await assertStoresAgree(restarted, graph, { 'void-blocked': 'blocked', 'void-seen': 'seen', 'void-same': 'trusted', 'void-only': 'unknown' })
})

test('a verified level from releases that checked no signature is reset, and Neo4j does not bring it back', async (t) => {
  const graph = fresh(t)
  // peers.json as 0.17.5 left it, with the same levels in Neo4j nodes the mirror did not write
  const old = (serverId, trustLevel) => ({ ...manifest(serverId), endpoint: endpoint(serverId), trustLevel, ...(trustLevel !== 'unknown' && { verifiedAt: '2026-01-01T00:00:00.000Z' }) })
  fs.mkdirSync(path.join(DATA, 'federation'), { recursive: true })
  fs.writeFileSync(path.join(DATA, 'federation', 'peers.json'), JSON.stringify([old('void-verified', 'verified'), old('void-trusted', 'trusted'), old('void-lower', 'unknown')]))
  // void-lower was verified in Neo4j only, void-graphonly is a peer the store never had
  for (const node of [old('void-verified', 'verified'), old('void-trusted', 'trusted'), old('void-lower', 'verified'), old('void-graphonly', 'verified')]) graph.nodes.set(node.serverId, node)
  migration.up({ dataDir: DATA, appDir: DATA, log: { info: () => {}, warn: () => {}, error: () => {} } })

  const run = boot(graph)
  await assertStoresAgree(run, graph, { 'void-verified': 'seen', 'void-trusted': 'trusted', 'void-lower': 'seen', 'void-graphonly': 'seen' })
  for (const serverId of ['void-verified', 'void-lower', 'void-graphonly']) {
    const { reverify, verifiedAt } = run.federation.getPeer(serverId)
    assert.equal(reverify.reason, 'legacy-verification', serverId)
    assert.ok(Date.parse(reverify.at), serverId)
    assert.equal(verifiedAt, undefined, serverId)
  }
  assert.equal(run.federation.getPeer('void-trusted').reverify, undefined)

  // Verifying or trusting the peer again clears the mark; a later restart and reconcile keep the new level
  run.federation.raiseTrust('void-verified', 'verified')
  run.federation.setTrustLevel('void-lower', 'trusted')
  run.federation.blockPeer('void-graphonly')
  const restarted = boot(graph)
  await restarted.peerService.reconcile(restarted.federation)
  await assertStoresAgree(restarted, graph, { 'void-verified': 'verified', 'void-trusted': 'trusted', 'void-lower': 'trusted', 'void-graphonly': 'blocked' })
  assert.deepEqual(['void-verified', 'void-lower'].map(serverId => restarted.federation.getPeer(serverId).reverify), [undefined, undefined])
  assert.ok(Date.parse(restarted.federation.getPeer('void-verified').verifiedAt))

  // A lost peers.json is restored from nodes the mirror wrote, which hold the level as it was earned
  fs.rmSync(path.join(DATA, 'federation', 'peers.json'))
  await assertStoresAgree(boot(graph), graph, { 'void-verified': 'verified', 'void-trusted': 'trusted', 'void-lower': 'trusted', 'void-graphonly': 'blocked' })
})

test('a peer removed while Neo4j was down is not brought back by its node, blocked or not', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  add(run.federation, 'void-gone')
  add(run.federation, 'void-bad')
  run.federation.blockPeer('void-bad')
  await assertStoresAgree(run, graph)

  graph.up = false
  run.federation.removePeer('void-gone')
  run.federation.removePeer('void-bad')
  graph.up = true
  // Even a node that looks like one from before the mirror: the block that was kept says it was removed here
  delete graph.nodes.get('void-bad').mirrored
  await assertStoresAgree(boot(graph), graph, {})
})

test('a lost peers.json is restored from Neo4j, blocks included', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  add(run.federation, 'void-a')
  add(run.federation, 'void-bad')
  run.federation.setTrustLevel('void-a', 'trusted')
  run.federation.blockPeer('void-bad')
  await assertStoresAgree(run, graph)

  fs.rmSync(path.join(DATA, 'federation', 'peers.json'))
  const restored = boot(graph)
  assert.equal(restored.federation.getAllPeers().length, 0)
  // A peer rejoining before the first reconcile does not turn the empty file into the truth
  add(restored.federation, 'void-bad', { trustLevel: 'seen' })
  await assertStoresAgree(restored, graph, { 'void-a': 'trusted', 'void-bad': 'blocked' })
  assert.equal(boot(graph).federation.getPeer('void-bad').trustLevel, 'blocked', 'written back to peers.json')
})

test('a federation service that did not load peers.json never writes to Neo4j', async (t) => {
  const graph = fresh(t)
  const run = boot(graph)
  add(run.federation, 'void-real')
  await assertStoresAgree(run, graph)

  // Built by hand, as unit tests do: its few peers must not replace what a real database holds
  const peerService = graph.attach(new PeerService())
  const handBuilt = new FederationService()
  handBuilt.identity = { serverId: 'void-local' }
  handBuilt.savePeers = () => {}
  handBuilt.mirrorPeer = (serverId) => peerService.mirror(handBuilt, serverId)
  add(handBuilt, 'void-test')
  assert.equal(await handBuilt.mirrorPeer('void-test'), false)
  assert.equal(await peerService.reconcile(handBuilt), false)
  assert.deepEqual(trustByPeer(graph.nodes.values()), { 'void-real': 'unknown' })
})

test('the Neo4j node is written exactly as the store has the peer', async (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const writes = []
  t.mock.method(getNeo4jService(), 'write', async (cypher, params) => { writes.push({ cypher, params }) })
  const peerService = new PeerService()

  await peerService.writeNode({ serverId: 'void-min' })
  await peerService.writeNode({ serverId: 'void-bad', publicKey: 'pk', endpoint: 'relay://void-bad', trustLevel: 'blocked', blockedAt: '2026-12-01T00:00:00.000Z', blockReason: 'spam', plugins: [{ name: 'p' }] })
  await peerService.deleteNode('void-gone')

  const [minimal, blocked, deleted] = writes
  // Trust is set as given: no rule in the query can keep or change a level
  assert.match(minimal.cypher, /p\.trustLevel = \$trustLevel,/)
  assert.match(minimal.cypher, /p\.mirrored = true/)
  assert.doesNotMatch(minimal.cypher, /ON MATCH|ON CREATE/)
  // The driver drops undefined parameters, which fails the query: every one has a value
  const used = minimal.cypher.match(/\$\w+/g).map(name => name.slice(1))
  for (const name of used) assert.notEqual(minimal.params[name], undefined, name)
  assert.equal(minimal.params.trustLevel, 'unknown')
  assert.equal(blocked.params.trustLevel, 'blocked')
  assert.equal(blocked.params.blockReason, 'spam')
  assert.equal(blocked.params.plugins, '[{"name":"p"}]')
  assert.match(deleted.cypher, /DETACH DELETE/)
  assert.deepEqual(deleted.params, { serverId: 'void-gone' })
})

test('what a peer advertises about itself is kept only as short text', async (t) => {
  const run = boot(fresh(t))
  const { federation } = run
  federation.addPeer(manifest('void-objname', { customName: { toString: 'x' }, version: 42 }), endpoint('void-objname'))
  federation.addPeer(manifest('void-longnam', { customName: `  ${'n'.repeat(300)}  `, version: 'v'.repeat(100) }), endpoint('void-longnam'))
  federation.addPeer(manifest('void-goodnam', { customName: 'Alpha Loom' }), endpoint('void-goodnam'))
  const odd = federation.getPeer('void-objname')
  assert.equal(odd.customName, null)
  assert.equal(odd.version, undefined)
  const long = federation.getPeer('void-longnam')
  assert.equal(long.customName, 'n'.repeat(64))
  assert.equal(long.version.length, 64)
  assert.equal(federation.getPeer('void-goodnam').customName, 'Alpha Loom')
  // A later manifest without a usable name keeps the one on record
  federation.addPeer(manifest('void-goodnam', { customName: ['x'] }), endpoint('void-goodnam'), { reached: true })
  assert.equal(federation.getPeer('void-goodnam').customName, 'Alpha Loom')
  await run.settled()
})
