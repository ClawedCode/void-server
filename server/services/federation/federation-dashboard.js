// The Federation page's Overview: one read-only snapshot of the network as this server sees it, put
// together from the services that already hold each part. Nothing here contacts a peer, signs or sends
// anything; the only outside lookup is the relay auth wallet's $CLAWED balance (the token gate's cached
// RPC read, the same one GET /relay/status makes; it fails to the last balance read, never to 0).
//
//   peers    every peer in data/federation/peers.json but blocked ones, with how it is reached, whether
//            it is on the relay now, its health, and its last memory sync, audio sync and record mirror run
//   health   counts over those peers: by trust, by health band, online, direct, stale, median response
//   sync     memory sync (Neo4j sync states), audio sync (data/audio/sync-state.json), the record mirror
//            (data/federation/record-mirror.json and its scheduler job) and the inbox items from peers
//   token    the relay auth wallet's balance and tier, the next tier and which federation gates it opens
//            (the wallet the relay signs in with, read from the wallets and settings even while not connected)
//
// Each part is read on its own, within SECTION_TIMEOUT_MS: one that fails or is slow (Neo4j down, a stalled
// RPC) is marked unavailable with a fixed phrase and the rest still answers, so the snapshot never waits
// longer than that. A slow read keeps running and fills its cache for the next refresh: the memory counts
// are kept for MEMORY_STATS_TTL_MS, and a balance that does not answer in time is served from the last
// one read (marked stale). A service's own error text is never passed on.

const { toNumber } = require('../../lib/neo4j-number')
const { createTtlCache } = require('../../lib/ttl-cache')
const { advertisedText } = require('./federation-service')

// Health bands over a peer's health score (0 to 1; up 0.05 per success, down 0.1 per failure). Healthy is
// the threshold GET /status and /peers/neo4j/healthy already use; failing is eight failures in a row.
const HEALTHY_ABOVE = 0.5
const FAILING_AT_OR_BELOW = 0.2
// A peer not seen by this server's own checks for this long is stale
const STALE_AFTER_MS = 24 * 60 * 60 * 1000
const SECTION_TIMEOUT_MS = 3000
const MEMORY_STATS_TTL_MS = 30000
const TRUST_LEVELS = ['trusted', 'verified', 'seen', 'unknown', 'blocked']
const INBOX_PEER_KINDS = new Set(['federation', 'record'])
const MIRROR_JOB_ID = 'federation-record-mirror'

const healthBand = (score) => {
  const value = typeof score === 'number' ? score : 1
  if (value > HEALTHY_ABOVE) return 'healthy'
  return value > FAILING_AT_OR_BELOW ? 'degraded' : 'failing'
}

const isoOrNull = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null)
const latest = (values) => values.filter(Boolean).reduce((newest, at) => (newest === null || at > newest ? at : newest), null)

const median = (numbers) => {
  if (numbers.length === 0) return null
  const sorted = [...numbers].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

// Settles to { ok: true, value } or { ok: false }: a part that cannot be read never fails the snapshot
const attempt = (fn) => Promise.resolve().then(fn).then((value) => ({ ok: true, value }), () => ({ ok: false }))

const withTimeout = (promise, ms) => {
  let timer = null
  const timedOut = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms) })
  return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer))
}

// Memory sync states are FederationSync nodes: keep the peer, when and how many, as plain values
const memorySyncByPeer = (states) => new Map((Array.isArray(states) ? states : [])
  .filter((s) => typeof s?.peerId === 'string')
  .map((s) => [s.peerId, { lastSync: isoOrNull(s.lastSync), imported: toNumber(s.memoriesImported, 0) }]))

const audioSyncByPeer = (states) => new Map(Object.entries(states && typeof states === 'object' ? states : {})
  .map(([peerId, s]) => [peerId, { lastSync: isoOrNull(s?.lastSync), imported: toNumber(s?.tracksImported, 0) }]))

const mirrorByPeer = (mirror) => new Map((mirror?.peers ?? []).map((p) => [p.serverId, {
  lastRun: isoOrNull(p.lastRun), result: p.result ?? null, stored: p.stored ?? 0, error: p.error ?? null
}]))

// Why a peer wants the owner's attention, most pressing first, as codes the page words:
// reverify (an earlier release verified it without a signature), failing (health), mirror-failed
const attentionOf = (peer) => [
  peer.reverify && 'reverify',
  peer.band === 'failing' && 'failing',
  peer.sync.records?.result === 'error' && 'mirror-failed'
].filter(Boolean)

/**
 * Peers and the health metrics over them. `relayOnline` is the Set of server IDs on the relay now, or null
 * when this server is not on a relay (DHT mode): online is then unknown, not false.
 */
function summarizePeers(allPeers, { relayOnline = null, memorySync = new Map(), audioSync = new Map(), mirror = new Map(), now = Date.now() } = {}) {
  const byTrust = Object.fromEntries(TRUST_LEVELS.map((level) => [level, 0]))
  for (const peer of allPeers) byTrust[TRUST_LEVELS.includes(peer.trustLevel) ? peer.trustLevel : 'unknown']++

  const peers = allPeers.filter((peer) => peer.trustLevel !== 'blocked').map((peer) => {
    const lastSeen = isoOrNull(peer.lastSeen)
    const entry = {
      serverId: peer.serverId,
      name: advertisedText(peer.customName),
      trustLevel: TRUST_LEVELS.includes(peer.trustLevel) ? peer.trustLevel : 'unknown',
      reach: String(peer.endpoint || '').startsWith('relay://') ? 'relay' : 'direct',
      online: relayOnline ? relayOnline.has(peer.serverId) : null,
      healthScore: typeof peer.healthScore === 'number' ? peer.healthScore : 1,
      band: healthBand(peer.healthScore),
      failedChecks: peer.failedChecks || 0,
      lastSeen,
      stale: !lastSeen || now - Date.parse(lastSeen) > STALE_AFTER_MS,
      responseMs: typeof peer.lastResponseTime === 'number' ? peer.lastResponseTime : null,
      version: advertisedText(peer.version),
      reverify: Boolean(peer.reverify),
      sync: {
        memories: memorySync.get(peer.serverId) ?? null,
        audio: audioSync.get(peer.serverId) ?? null,
        records: mirror.get(peer.serverId) ?? null
      }
    }
    return { ...entry, attention: attentionOf(entry) }
  })

  const count = (pred) => peers.filter(pred).length
  const health = {
    total: peers.length,
    blocked: byTrust.blocked,
    byTrust,
    bands: { healthy: count((p) => p.band === 'healthy'), degraded: count((p) => p.band === 'degraded'), failing: count((p) => p.band === 'failing') },
    online: relayOnline ? count((p) => p.online) : null,
    direct: count((p) => p.reach === 'direct'),
    stale: count((p) => p.stale),
    attention: count((p) => p.attention.length > 0),
    averageHealth: peers.length ? Math.round((peers.reduce((sum, p) => sum + p.healthScore, 0) / peers.length) * 100) / 100 : null,
    medianResponseMs: median(peers.map((p) => p.responseMs).filter((ms) => ms !== null)),
    lastSeen: latest(peers.map((p) => p.lastSeen))
  }
  return { peers, health }
}

/**
 * Where a balance stands among the access tiers: its tier, the next one and how far off it is, and which
 * federation gates it opens. `tiers` maps tier name to threshold (whole tokens), `gates` feature to tier.
 */
function tierStanding(balance, { tiers, gates }) {
  const ordered = Object.entries(tiers).sort((a, b) => a[1] - b[1])
  const reached = ordered.filter(([, threshold]) => balance >= threshold)
  const [tier] = reached[reached.length - 1] ?? ordered[0]
  const next = ordered.find(([, threshold]) => threshold > balance)
  const rank = (name) => ordered.findIndex(([n]) => n === name)
  return {
    tier,
    nextTier: next ? { name: next[0], threshold: next[1], remaining: next[1] - balance } : null,
    gates: Object.entries(gates).map(([feature, required]) => ({ feature, tier: required, open: rank(required) <= rank(tier) }))
  }
}

// The caches a dashboard keeps between snapshots: the memory sync counts (a full count over the graph) and
// the last balance read per wallet. getFederationDashboard() shares one set across requests.
const createCaches = () => ({ memory: createTtlCache({ maxSize: 1 }), balances: new Map() })

/**
 * The snapshot. Every dependency is injected so the parts can be tested alone; getFederationDashboard()
 * wires the real services.
 */
function createFederationDashboard({ federation, relayWallet, memorySync, audioSync, recordMirror, mirrorJob, inbox, tokenGate, caches = createCaches(), timeoutMs = SECTION_TIMEOUT_MS, now = () => Date.now() }) {
  const section = (fn) => attempt(() => withTimeout(Promise.resolve().then(fn), timeoutMs))

  const memoryStats = () => caches.memory.getOrSet('stats', MEMORY_STATS_TTL_MS, async () => (
    await memorySync.isAvailable() ? { available: true, stats: await memorySync.getStats() } : { available: false }
  ))

  // A read that answers updates the last known balance, also after the snapshot stopped waiting for it. The
  // token gate itself answers its last balance read (stale) when the RPC fails, and rejects only without one.
  const readBalance = (publicKey) => tokenGate.readClawedBalance(publicKey, { remember: true }).then((read) => {
    caches.balances.set(publicKey, { balance: read.balance, at: read.at, stale: read.stale })
    return read
  })

  // The relay wallet's standing. Without a fresh balance: the last one read, marked stale; without any, the
  // lowest tier for no wallet, and an unknown tier (null, gates open: null) when it could not be read
  const tokenPart = async () => {
    const { token, tiers, features } = tokenGate.getConfig()
    const wallet = await section(relayWallet)
    const authWallet = wallet.ok ? wallet.value : null
    const fresh = authWallet?.publicKey ? await section(() => readBalance(authWallet.publicKey)) : { ok: false }
    // A fresh read is in the cache by now; without one, the entry there is the last balance read, used for
    // as long as the token gate would use it (an hour)
    const cached = authWallet?.publicKey ? caches.balances.get(authWallet.publicKey) : null
    const entry = cached && (fresh.ok || now() - Date.parse(cached.at) <= tokenGate.LAST_KNOWN_TTL_MS) ? cached : null
    const balance = entry ? entry.balance : null
    const available = balance !== null
    const reason = available ? null : wallet.ok && !authWallet ? 'no-wallet' : 'lookup-failed'
    // No wallet holds nothing (the lowest tier); a balance that could not be read is unknown, not 0
    const standing = reason === 'lookup-failed'
      ? { tier: null, nextTier: null, gates: tierStanding(0, { tiers, gates: features }).gates.map((gate) => ({ ...gate, open: null })) }
      : tierStanding(available ? balance : 0, { tiers, gates: features })
    return {
      symbol: token.symbol,
      wallet: authWallet ? { publicKey: authWallet.publicKey, label: advertisedText(authWallet.label) } : null,
      tiers,
      available,
      stale: available && (!fresh.ok || entry.stale),
      checkedAt: entry ? entry.at : null,
      reason,
      balance,
      ...standing
    }
  }

  const snapshot = async () => {
    const at = now()
    const relayStatus = federation.getRelayStatus()
    const relayEnabled = relayStatus.relayEnabled === true
    const relayOnline = relayEnabled ? new Set((relayStatus.peers ?? []).map((p) => p.serverId)) : null

    const [memory, audio, mirror, job, held, token] = await Promise.all([
      section(memoryStats),
      section(() => audioSync.getStats()),
      section(() => recordMirror.status()),
      section(() => mirrorJob()),
      section(() => inbox.list()),
      tokenPart()
    ])

    const memoryStates = memory.ok && memory.value.available ? memorySyncByPeer(memory.value.stats.syncStates) : new Map()
    const audioStates = audio.ok ? audioSyncByPeer(audio.value.syncStates) : new Map()
    const mirrorStates = mirror.ok ? mirrorByPeer(mirror.value) : new Map()
    const { peers, health } = summarizePeers(federation.listPeers({ includeBlocked: true }), {
      relayOnline, memorySync: memoryStates, audioSync: audioStates, mirror: mirrorStates, now: at
    })

    const mirrorRuns = mirror.ok ? mirror.value.peers.map((p) => p.result) : []
    const peerItems = held.ok ? held.value.items.filter((item) => INBOX_PEER_KINDS.has(item.kind)) : []

    return {
      generatedAt: new Date(at).toISOString(),
      self: {
        serverId: federation.identity.serverId,
        name: federation.identity.customName || null,
        version: federation.getVersion(),
        mode: relayEnabled ? 'relay' : federation.dht ? 'dht' : 'offline',
        uptimeSeconds: Math.round(process.uptime())
      },
      relay: relayEnabled
        ? { enabled: true, connected: Boolean(relayStatus.connected), authenticated: Boolean(relayStatus.authenticated), url: relayStatus.relayUrl || null, sessionExpiresAt: relayStatus.sessionExpiresAt ?? null, online: relayOnline.size }
        : { enabled: false },
      dht: federation.dht ? (({ nodeCount, bootstrapNodes, isBootstrapped }) => ({ nodeCount, bootstrapNodes, isBootstrapped }))(federation.dht.getStatus()) : null,
      peers,
      health,
      sync: {
        memories: !memory.ok
          ? { available: false, reason: 'read-failed' }
          : !memory.value.available
            ? { available: false, reason: 'neo4j-unavailable' }
            : { available: true, federated: memory.value.stats.totalFederated, peersSynced: memoryStates.size, lastSync: latest([...memoryStates.values()].map((s) => s.lastSync)) },
        audio: audio.ok
          ? { available: true, federated: audio.value.totalFederated, peersSynced: audioStates.size, lastSync: latest([...audioStates.values()].map((s) => s.lastSync)) }
          : { available: false, reason: 'read-failed' },
        records: mirror.ok
          ? {
              available: true,
              mode: mirror.value.settings.mode,
              usedBytes: mirror.value.usage.bytes,
              mirrored: mirror.value.usage.count,
              maxBytes: mirror.value.settings.maxBytes,
              pendingApply: mirror.value.pendingApply,
              peers: mirror.value.peers.length,
              runs: { ok: mirrorRuns.filter((r) => r === 'ok').length, failed: mirrorRuns.filter((r) => r === 'error').length, skipped: mirrorRuns.filter((r) => r === 'skipped').length },
              // The job's last run, else the newest saved peer run (the job is registered only once federation starts)
              lastRun: latest([job.ok && job.value ? isoOrNull(job.value.lastRun) : null, ...[...mirrorStates.values()].map((p) => p.lastRun)]),
              nextRun: job.ok && job.value ? isoOrNull(job.value.nextRun) : null,
              scheduled: Boolean(job.ok && job.value && job.value.enabled && !job.value.suspended)
            }
          : { available: false, reason: 'read-failed' },
        inbox: held.ok
          ? { available: true, fromPeers: peerItems.length, total: held.value.count, cap: held.value.cap }
          : { available: false, reason: 'read-failed' }
      },
      token
    }
  }

  return { snapshot }
}

// Shared by every request, so a slow read still fills them for the next refresh
const sharedCaches = createCaches()

// Built per call: the federation service is created on first use and may be replaced after a failed start
function getFederationDashboard() {
  const { getFederationService } = require('./federation-service')
  const { getMemorySyncService } = require('./memory-sync-service')
  const { getNeo4jService } = require('../neo4j-service')
  const { getRecordMirror } = require('./records/record-mirror')
  const { getScheduler } = require('../scheduler')
  const { getMemoryInbox } = require('../memory-inbox')
  return createFederationDashboard({
    federation: getFederationService(),
    relayWallet: () => require('./relay-client-service').relayWallets().authWallet,
    memorySync: { isAvailable: () => getNeo4jService().isAvailable(), getStats: () => getMemorySyncService().getStats() },
    audioSync: require('./audio-sync-service'),
    recordMirror: getRecordMirror(),
    mirrorJob: () => getScheduler().get(MIRROR_JOB_ID),
    inbox: getMemoryInbox(),
    tokenGate: require('./token-gate-service'),
    caches: sharedCaches
  })
}

module.exports = { createFederationDashboard, getFederationDashboard, summarizePeers, tierStanding, healthBand }
