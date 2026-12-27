// The automatic reader of published memories, between two disposable servers: a publisher whose real export is
// signed by a throwaway "treasury" wallet, a relay hub stub that stores it and serves /memories/since, and a
// second server with the real relay client and memory inbox. All data is synthetic and nothing leaves loopback.
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.VOID_DATA_DIR = tmpDir('published-memories-')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58 = require('bs58').default
const { startRelayHub } = require('../../packages/federation-bootstrap/tests/helpers/relay-hub')
const walletService = require('../../server/services/wallet/wallet-service')
const { RelayClientService } = require('../../server/services/federation/relay-client-service')
const { PublishedMemoryReader } = require('../../server/services/federation/published-memory-reader')
const { MemorySyncService } = require('../../server/services/federation/memory-sync-service')
const { createMemoryInbox } = require('../../server/services/memory-inbox')

const PUBLISHER = 'void-aaaa1111'
const RECEIVER = 'void-bbbb2222'
const keys = (seed) => nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
const treasury = keys(7)
const stranger = keys(9)
const address = (pair) => bs58.encode(pair.publicKey)

const until = async (check, ms = 5000) => {
  const started = Date.now()
  while (!await check()) {
    if (Date.now() - started > ms) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

// The publisher's export, signed by `wallet`, as POST /memories/publish sends it
async function publish(t, wallet, memories) {
  const groups = t.mock.method(walletService, 'getWalletGroups', () => [{ name: 'W', addresses: [{ publicKey: address(wallet) }] }])
  const sign = t.mock.method(walletService, 'signMessage', (publicKey, message) => ({ success: true, signature: bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf8'), wallet.secretKey)) }))
  const publisher = new MemorySyncService({
    federation: { identity: { serverId: PUBLISHER, publicKey: 'pk' }, sign: () => 'manifest-signature' },
    memories: { listMemories: async () => ({ memories }) },
    links: { exportable: async () => [] }
  })
  const exported = await publisher.exportMemories()
  groups.mock.restore()
  sign.mock.restore()
  return exported.memories
}

const memory = (id, text, extra = {}) => ({ id: `mem_${id}`, content: { text }, category: 'emergence', stage: 1, importance: 0.5, tags: [], timestamp: '2026-01-01T00:00:00.000Z', ...extra })

// What the hub keeps, and its /memories/since route: two records a page
function memoryStore() {
  const store = { entries: [], clock: 0, asked: [], fail: 0, expired: 0 }
  store.add = (records) => records.forEach(record => store.entries.push({ record: JSON.parse(JSON.stringify(record)), storedAt: ++store.clock }))
  store.onRequest = (req, res) => {
    const match = req.url.match(/^\/api\/federation\/memories\/since\/(\d+)\?limit=\d+$/)
    const answer = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (!match || !/^Bearer session-\d+$/.test(req.headers.authorization)) return answer(404, {})
    const since = Number(match[1])
    store.asked.push(since)
    if (store.expired > 0 && store.expired--) return answer(401, { success: false })
    if (store.fail > 0 && store.fail--) return answer(500, { success: false })
    const newer = store.entries.filter(entry => entry.storedAt > since)
    const page = newer.slice(0, 2)
    answer(200, { success: true, memories: page.map(entry => entry.record), cursor: page.at(-1)?.storedAt ?? since, hasMore: page.length < newer.length })
  }
  return store
}

// A second server: its relay client, reader and review inbox
function receiver(t, { name = 'receiver', cap, reconcileMs } = {}) {
  const inbox = createMemoryInbox({ file: path.join(process.env.VOID_DATA_DIR, `${name}-inbox.json`), ...(cap && { cap }) })
  const federation = {
    identity: { serverId: RECEIVER, publicKey: 'pk-receiver' },
    getManifest: () => ({ serverId: RECEIVER }),
    addPeer: () => {},
    updatePeerHealth: () => {},
    getPeer: () => null
  }
  const sync = new MemorySyncService({ federation, inbox })
  sync.getExistingContentHashes = async () => new Set()
  const client = new RelayClientService()
  client.reconnect = { delayMs: 20, maxDelayMs: 50, attempts: 100 }
  const file = path.join(process.env.VOID_DATA_DIR, `${name}-cursor.json`)
  client.publishedMemories = new PublishedMemoryReader({ client, sync, file, retryMs: 30, reconcileMs })
  client.initialize(federation)
  t.after(() => client.disconnect())
  return {
    client,
    inbox,
    texts: async () => (await inbox.list()).items.map(item => item.proposed.text).sort(),
    cursor: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).cursor : 0)
  }
}

const setup = async (t) => {
  t.mock.method(console, 'log', () => {})
  const store = memoryStore()
  const hub = await startRelayHub({ onRequest: store.onRequest })
  t.after(() => hub.close())
  process.env.RELAY_URL = hub.url
  process.env.FEDERATION_TREASURY_SIGNER = address(treasury)
  t.after(() => { delete process.env.RELAY_URL; delete process.env.FEDERATION_TREASURY_SIGNER })
  // Each test starts without a session of an earlier hub
  fs.rmSync(path.join(process.env.VOID_DATA_DIR, 'federation-session.json'), { force: true })
  return { store, hub }
}

// The receiving server signs in with its own wallet
const receiverWallet = (t) => {
  t.mock.method(walletService, 'getWalletGroups', () => [{ name: 'R', addresses: [{ publicKey: address(stranger) }] }])
  t.mock.method(walletService, 'signMessage', (publicKey, message) => ({ success: true, signature: bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf8'), stranger.secretKey)) }))
}

test('published memories arrive by themselves, through reconnects and restarts of hub and peer', async (t) => {
  const { store, hub } = await setup(t)
  const first = await publish(t, treasury, [
    memory(1, 'alpha', { scope: 'shared' }),
    memory(2, 'beta'),
    memory(3, 'gamma'),
    memory(4, 'never published', { scope: 'private' })
  ])
  store.add(first)
  receiverWallet(t)

  // On connect: every page, from 0, into the review inbox
  const peer = receiver(t)
  await until(() => peer.cursor() === 3)
  assert.deepEqual(await peer.texts(), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(store.asked, [0, 2])
  const [item] = (await peer.inbox.list()).items
  assert.deepEqual([item.kind, item.source.sourceServerId], ['federation', PUBLISHER])

  // The same records delivered again are not held again, even once the owner dismissed one
  await peer.inbox.dismiss(item.id)
  store.add(first)
  hub.emit('relay:memories-updated', { count: 3 })
  await until(() => peer.cursor() === 6)
  assert.equal((await peer.inbox.list()).count, 2)

  // Published while this server was disconnected: read on reconnect
  const delta = await publish(t, treasury, [memory(5, 'delta')])
  receiverWallet(t)
  hub.drop()
  store.add(delta)
  await until(async () => (await peer.texts()).includes('delta'))
  await until(() => peer.cursor() === 7)

  // The hub restarts on the same address and keeps its store
  await hub.close()
  const epsilon = await publish(t, treasury, [memory(6, 'epsilon')])
  receiverWallet(t)
  store.add(epsilon)
  const again = await startRelayHub({ onRequest: store.onRequest, port: hub.port })
  t.after(() => again.close())
  // An orderly shutdown tells socket.io not to reconnect by itself
  peer.client.disconnect()
  peer.client.connect()
  await until(() => peer.cursor() === 8)
  assert.ok((await peer.texts()).includes('epsilon'))

  // This server restarts: it asks from where it was, not from 0
  peer.client.disconnect()
  store.asked.length = 0
  const restarted = receiver(t)
  await until(() => store.asked.length > 0)
  assert.deepEqual(store.asked, [8])
  assert.equal((await restarted.inbox.list()).count, 4)
})

test('a record without the treasury signature over its content is refused', async (t) => {
  const { store } = await setup(t)
  const [good, tampered, unsigned] = await publish(t, treasury, [memory(1, 'good'), memory(2, 'was signed'), memory(3, 'hash only')])
  const [foreign] = await publish(t, stranger, [memory(4, 'not the treasury')])
  const claimed = { ...foreign, federation: { ...foreign.federation, signer: address(treasury) } }
  const altered = { ...tampered, content: { ...tampered.content, context: 'added later' } }
  const rewritten = { ...good, content: { ...good.content, text: 'rewritten' } }
  delete unsigned.federation.contentSignature
  // Even logging a malformed ID must not throw and pin the cursor before a valid record.
  const malformed = { ...good, id: { toString: null, valueOf: null } }
  store.add([foreign, claimed, altered, rewritten, unsigned, null, malformed, good])
  receiverWallet(t)

  const peer = receiver(t, { name: 'refusals' })
  // Refused records do not hold the cursor back
  await until(() => peer.cursor() === 8)
  assert.deepEqual(await peer.texts(), ['good'])
})

test('a failed request, an expired session and a full inbox are tried again without losing anything', async (t) => {
  const { store, hub } = await setup(t)
  store.add(await publish(t, treasury, [memory(1, 'one'), memory(2, 'two')]))
  store.fail = 1
  store.expired = 1
  receiverWallet(t)

  const peer = receiver(t, { name: 'retries', cap: 1 })
  await until(async () => (await peer.texts()).length === 1)
  // Signed in again for the expired session, and the page that did not fit is still ahead of the cursor
  assert.equal(hub.received.filter(([event]) => event === 'relay:auth').length, 2)
  assert.equal(peer.cursor(), 0)

  const [held] = (await peer.inbox.list()).items
  await peer.inbox.dismiss(held.id)
  await until(() => peer.cursor() === 2)
  assert.equal((await peer.inbox.list()).count, 1)
  assert.notEqual((await peer.texts())[0], held.proposed.text)
})

test('reconciliation catches memories loaded after database recovery and stops on disconnect', async (t) => {
  const { store } = await setup(t)
  const first = await publish(t, treasury, [memory(1, 'restored after database recovery')])
  receiverWallet(t)
  const peer = receiver(t, { name: 'recovery', reconcileMs: 50 })
  // The first read completes against the hub's temporarily empty in-memory store.
  await until(() => store.asked.length > 0 && peer.client.publishedMemories.running === null)
  store.add(first)
  // The hub rehydrates its database without a publish notice or a reconnect.
  await until(() => peer.cursor() === 1)
  assert.deepEqual(await peer.texts(), ['restored after database recovery'])
  peer.client.disconnect()
  const reads = store.asked.length
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(store.asked.length, reads)
})

test('reconciliation and notices coalesce without overlapping; stopping an in-flight read does not rearm it', async (t) => {
  const client = { isConnected: true, isAuthenticated: true, sessionToken: 'synthetic-session' }
  const reader = new PublishedMemoryReader({ client, retryMs: 20, reconcileMs: 20 })
  t.after(() => reader.stop())
  let active = 0
  let peak = 0
  const releases = []
  reader.readNew = async () => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => releases.push(resolve))
    active--
    return true
  }

  const first = reader.trigger()
  await until(() => releases.length === 1)
  assert.equal(reader.trigger(), first)
  assert.equal(reader.trigger(), first)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(releases.length, 1)
  releases[0]()
  await until(() => releases.length === 2)
  releases[1]()
  await first

  // The scheduled reconciliation starts a single read, and notices during it
  // are queued for one follow-up. Disconnecting drops that follow-up.
  await until(() => releases.length === 3)
  const third = reader.trigger()
  assert.equal(reader.trigger(), third)
  client.isConnected = false
  reader.stop()
  releases[2]()
  await third
  await reader.trigger()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(releases.length, 3)
  assert.equal(peak, 1)
})

test('an unauthenticated connection does not reconcile until registered', async (t) => {
  const client = { isConnected: true, isAuthenticated: false, sessionToken: null }
  const reader = new PublishedMemoryReader({ client, reconcileMs: 20 })
  t.after(() => reader.stop())
  let reads = 0
  reader.readNew = async () => { reads++; return true }
  await reader.trigger()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(reads, 0)
  client.isAuthenticated = true
  client.sessionToken = 'synthetic-session'
  await reader.trigger()
  assert.equal(reads, 1)
})
