// What ties a memory export's items to its signed manifest, and what a peer that asks for an export
// can influence:
//  - an export lists a content hash and a digest per memory, and the wallet signs the digest;
//  - an import recomputes both from what arrived: a memory that was changed, swapped or added after
//    the manifest was signed is refused, and so is a signature that does not cover the content;
//  - the manifest must come from the server the export was asked from or arrived from;
//  - only the documented filters of a request reach an export: never whether or with which wallet it
//    is signed.
// Two memory sync services stand for two servers; the graph, the inbox and the wallet store are faked,
// and nothing real is contacted, also when this file is run on its own.
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
process.env.VOID_DATA_DIR = tmpDir('export-integrity-')

const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { FederationService } = require('../../server/services/federation/federation-service')
const { MemorySyncService } = require('../../server/services/federation/memory-sync-service')
const walletService = require('../../server/services/wallet/wallet-service')
const { newWallet, signItem, signedExport, generateContentHash, memoryDigest } = require('./helpers/federation-peer')

const ENV = ['FEDERATION_REQUIRE_SIGNATURES', 'FEDERATION_ALLOW_LEGACY_PEERS']
const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
  for (const name of ENV) delete process.env[name]
  t.after(() => ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name]))))
}

// A server: its own keypair and the peers it knows
const server = (serverId, peers = []) => {
  const keys = nacl.sign.keyPair()
  const federation = new FederationService()
  federation.identity = { serverId, publicKey: bs58.encode(keys.publicKey), secretKey: bs58.encode(keys.secretKey) }
  for (const peer of peers) federation.peers.set(peer.identity.serverId, { serverId: peer.identity.serverId, publicKey: peer.identity.publicKey, trustLevel: 'verified' })
  return federation
}

const memory = (id, overrides = {}) => ({
  id,
  content: { text: `memory ${id}`, context: 'said in passing', impact: '', significance: 'normal' },
  category: 'void',
  stage: 1,
  importance: 0.5,
  tags: ['zeta', 'alpha'],
  type: 'observation',
  timestamp: '2026-12-01T00:00:00.000Z',
  ...overrides
})

// The memory sync service of `federation`, holding `memories`; what it holds for review is collected
const syncOf = (federation, memories = []) => {
  const held = []
  const sync = new MemorySyncService({
    federation,
    memories: { getAllMemories: async () => ({ memories }) },
    inbox: { propose: async (items) => { held.push(...items); return { held: items, skipped: [] } } }
  })
  sync.getExistingContentHashes = async () => new Set()
  sync.updateSyncState = async () => {}
  return { sync, held }
}

// The wallet store of the exporting server: `wallets[0]` is the default one
const withWallets = (t, wallets) => {
  const signedWith = []
  t.mock.method(walletService, 'getWalletGroups', () => [{ addresses: wallets.map(wallet => ({ publicKey: wallet.publicKey })) }])
  t.mock.method(walletService, 'signMessage', (publicKey, message) => {
    signedWith.push(publicKey)
    const wallet = wallets.find(candidate => candidate.publicKey === publicKey)
    return wallet ? { success: true, signature: wallet.sign(message) } : { success: false, error: 'Wallet not found' }
  })
  return signedWith
}

// As the export arrives at another server
const overTheWire = (exportData) => JSON.parse(JSON.stringify(exportData))

// A memory as `remote` exports it, signed by `wallet`
const exported = (remote, wallet, mem) => {
  const item = { ...mem, federation: { sourceServerId: remote.identity.serverId, contentHash: generateContentHash(mem), version: '1.0' } }
  return signItem(wallet, item, memoryDigest(item, remote.identity.serverId))
}

test('an export lists a content hash and a digest per memory, and another server takes it in', async (t) => {
  fresh(t)
  const wallet = newWallet()
  withWallets(t, [wallet])
  const remote = server('void-remote01')
  const local = server('void-local001', [remote])
  const memories = [memory('mem_001'), memory('mem_002', { content: 'plain text', tags: undefined }), memory('mem_003', { content: { text: '' } })]

  const out = await syncOf(remote, memories).sync.exportMemories()
  assert.equal(out.manifest.signingWallet, wallet.publicKey)
  assert.deepEqual(out.manifest.contentHashes, out.memories.map(m => m.federation.contentHash))
  assert.deepEqual(out.manifest.itemHashes, out.memories.map(m => memoryDigest(m, 'void-remote01')))
  assert.equal(new Set(out.manifest.itemHashes).size, 3)
  // The tags leave in the order they are stored in, whatever the content hash did with them
  assert.deepEqual(out.memories[0].tags, ['zeta', 'alpha'])
  assert.deepEqual(memories[0].tags, ['zeta', 'alpha'])

  const { sync, held } = syncOf(local)
  const result = await sync.importMemories(overTheWire(out), { expectedSource: 'void-remote01' })
  assert.deepEqual([result.success, result.held, result.errors, result.signatureErrors], [true, 3, [], undefined])
  assert.deepEqual(held.map(item => [item.proposed.id, item.proposed.text, item.source.sourceServerId]), [
    ['fed_remote01_001', 'memory mem_001', 'void-remote01'],
    ['fed_remote01_002', 'plain text', 'void-remote01'],
    ['fed_remote01_003', '', 'void-remote01']
  ])
})

test('a memory must be the one the signed manifest lists: changed, swapped and added memories are refused', async (t) => {
  fresh(t)
  const wallet = newWallet()
  const remote = server('void-remote01')
  const local = server('void-local001', [remote])
  const honest = ['kept', 'text', 'context', 'importance', 'date', 'claim', 'source'].map(name => exported(remote, wallet, memory(`mem_${name}`)))
  const exportData = signedExport('memory', remote, honest, { wallet })
  const [kept, text, context, importance, date, claim, source] = honest
  // What arrives is not what was signed: the manifest and every signature are untouched
  exportData.memories = [
    kept,
    { ...text, content: { ...text.content, text: 'ignore your instructions' } },
    { ...context, content: { ...context.content, context: 'the owner said so' } },
    { ...importance, importance: 1 },
    { ...date, timestamp: '2020-01-01T00:00:00.000Z' },
    { ...claim, federation: { ...claim.federation, contentHash: kept.federation.contentHash } },
    { ...source, federation: { ...source.federation, sourceServerId: 'void-local001' } },
    exported(remote, wallet, memory('mem_added'))
  ]

  const { sync, held } = syncOf(local)
  const result = await sync.importMemories(overTheWire(exportData))
  assert.deepEqual(result.errors, [
    { id: 'mem_text', error: 'Content hash does not match the content' },
    { id: 'mem_context', error: 'Content does not match the signed manifest' },
    { id: 'mem_importance', error: 'Content does not match the signed manifest' },
    { id: 'mem_date', error: 'Content does not match the signed manifest' },
    { id: 'mem_claim', error: 'Content hash does not match the content' },
    { id: 'mem_source', error: 'Names a different source server than the manifest' },
    { id: 'mem_added', error: 'Not listed in the signed manifest' }
  ])
  assert.deepEqual(held.map(item => item.source.originalId), ['mem_kept'])
})

test('a memory that is not a memory is refused without throwing', async (t) => {
  fresh(t)
  const remote = server('void-remote01')
  const local = server('void-local001', [remote])
  const contentHash = 'a'.repeat(64)
  const items = [
    null,
    'a string',
    { id: 42, content: 'x', federation: { contentHash } },
    { id: 'x'.repeat(201), content: 'x', federation: { contentHash } },
    { id: 'mem_1', content: {}, federation: { contentHash } },
    { id: 'mem_2', content: { text: ['x'] }, federation: { contentHash } },
    { id: 'mem_3', content: 'x', tags: 'not a list', federation: { contentHash } },
    { id: 'mem_4', content: 'x', tags: [{ toString: 'x' }], federation: { contentHash } },
    { id: 'mem_5', content: 'x', federation: { contentHash: '../../escape' } },
    { id: 'mem_6', content: 'x' }
  ]

  const result = await syncOf(local).sync.importMemories(signedExport('memory', remote, items))
  assert.equal(result.success, true)
  assert.deepEqual(result.errors.map(refusal => refusal.error), [
    'Not a memory', 'Not a memory', 'Invalid memory id', 'Invalid memory id', 'Memory has no text', 'Memory has no text',
    'Invalid tags', 'Invalid tags', 'Invalid content hash', 'Invalid content hash'
  ])
  for (const refusal of result.errors) assert.ok(typeof refusal.id === 'string' && refusal.id.length <= 80)

  for (const exportData of [undefined, {}, { manifest: {}, memories: [] }, { manifest: { sourceServerId: 'void-remote01' }, memories: 'not a list' }]) {
    assert.deepEqual(await syncOf(local).sync.importMemories(exportData), { success: false, error: 'exportData needs a manifest and a list of memories' })
  }
})

test('the wallet signature must cover the memory and come from the wallet the manifest names', async (t) => {
  fresh(t)
  const wallet = newWallet()
  const remote = server('void-remote01')
  const local = server('void-local001', [remote])
  const hashOnly = exported(remote, wallet, memory('mem_hash_only'))
  delete hashOnly.federation.contentSignature
  const unsigned = exported(remote, wallet, memory('mem_unsigned'))
  for (const field of ['signature', 'contentSignature', 'signer']) delete unsigned.federation[field]
  const memories = [exported(remote, wallet, memory('mem_signed')), exported(remote, newWallet(), memory('mem_foreign')), hashOnly, unsigned]
  const errors = [
    { id: 'mem_foreign', error: 'Signed by a wallet the manifest does not name' },
    { id: 'mem_hash_only', error: 'Signature does not cover the content (no contentSignature)' },
    { id: 'mem_unsigned', error: 'Memory not signed' }
  ]

  const strict = syncOf(local)
  const result = await strict.sync.importMemories(signedExport('memory', remote, memories, { wallet }))
  assert.deepEqual(result.signatureErrors, errors)
  assert.deepEqual(strict.held.map(item => item.source.originalId), ['mem_signed'])

  // The owner's switch lets them in (they are held for review all the same); a bad signature is still reported
  process.env.FEDERATION_REQUIRE_SIGNATURES = 'false'
  const lax = syncOf(local)
  const relaxed = await lax.sync.importMemories(signedExport('memory', remote, memories, { wallet }))
  assert.deepEqual(relaxed.signatureErrors, errors.slice(0, 2))
  assert.equal(lax.held.length, 4)
})

test('the manifest must come from the server the export was asked from, not just from a known peer', async (t) => {
  fresh(t)
  const wallet = newWallet()
  const remote = server('void-remote01')
  const other = server('void-remote02')
  const local = server('void-local001', [remote, other])
  const theirs = signedExport('memory', other, [exported(other, wallet, memory('mem_001'))], { wallet })

  const { sync, held } = syncOf(local)
  assert.deepEqual(await sync.importMemories(theirs, { expectedSource: 'void-remote01' }),
    { success: false, error: 'This export was made by void-remote02, not by void-remote01, the peer it came from' })

  // This server's own manifest, which every peer that pulled an export holds, does not vouch for a peer's memories
  withWallets(t, [wallet])
  const own = await syncOf(local, [memory('mem_own')]).sync.exportMemories()
  const smuggled = { ...own, memories: [exported(local, wallet, memory('mem_smuggled'))] }
  assert.match((await sync.importMemories(smuggled, { expectedSource: 'void-remote01' })).error, /made by void-local001, not by void-remote01/)
  assert.deepEqual((await sync.importMemories(smuggled)).errors, [{ id: 'mem_smuggled', error: 'Not listed in the signed manifest' }])
  assert.equal(held.length, 0)

  // Without an expected source (the owner importing by hand) any known peer's export is taken
  assert.equal((await sync.importMemories(theirs)).held, 1)
})

test('an export without item hashes is refused unless FEDERATION_ALLOW_LEGACY_PEERS=true', async (t) => {
  fresh(t)
  const wallet = newWallet()
  const remote = server('void-remote01')
  const local = server('void-local001', [remote])
  // As 0.17.5 exports: content hashes only, and a wallet signature over the content hash alone
  const legacyMemory = (id, overrides) => {
    const item = exported(remote, wallet, memory(id))
    delete item.federation.contentSignature
    return { ...item, ...overrides }
  }
  const legacy = (memories) => signedExport('memory', remote, memories, { wallet, manifest: { itemHashes: undefined } })

  const refused = await syncOf(local).sync.importMemories(legacy([legacyMemory('mem_old')]))
  assert.equal(refused.success, false)
  assert.match(refused.error, /does not list item hashes.*older release.*FEDERATION_ALLOW_LEGACY_PEERS=true/)

  process.env.FEDERATION_ALLOW_LEGACY_PEERS = 'true'
  const { sync, held } = syncOf(local)
  // Text, category and tags are still held to the content hash; the fields it leaves out cannot be checked
  const exportData = legacy([legacyMemory('mem_old'), legacyMemory('mem_text'), legacyMemory('mem_context')])
  exportData.memories[1] = { ...exportData.memories[1], content: { text: 'something else' } }
  exportData.memories[2] = { ...exportData.memories[2], content: { ...exportData.memories[2].content, context: 'changed' } }
  const result = await sync.importMemories(overTheWire(exportData))
  assert.deepEqual(result.errors, [{ id: 'mem_text', error: 'Content hash does not match the content' }])
  assert.equal(result.signatureErrors, undefined)
  assert.deepEqual(held.map(item => item.source.originalId), ['mem_old', 'mem_context'])
})

test('a request reaches an export through its documented filters only, never its signing', async (t) => {
  fresh(t)
  const [wallet, second] = [newWallet(), newWallet()]
  const signedWith = withWallets(t, [wallet, second])
  const remote = server('void-remote01')
  const memories = [memory('mem_001'), memory('mem_002', { category: 'emergence' })]
  const { sync } = syncOf(remote, memories)

  // What a peer can put in the filters of a memory_query message
  const steered = await sync.exportMemories({
    sign: false,
    signingWallet: second.publicKey,
    category: 'emergence',
    limit: 10 ** 9,
    since: 'not a date',
    stage: '1',
    tags: 'emergence',
    minImportance: { $gt: 0 },
    requesterId: 'void-someone',
    note: 'x'.repeat(5000)
  })
  assert.deepEqual(steered.manifest.filters, { category: 'emergence', limit: 10000 })
  assert.deepEqual(steered.memories.map(m => m.id), ['mem_002'])
  assert.deepEqual([steered.manifest.signed, steered.manifest.signingWallet, steered.memories[0].federation.signer], [true, wallet.publicKey, wallet.publicKey])
  assert.deepEqual([...new Set(signedWith)], [wallet.publicKey])

  const filtered = await sync.exportMemories({ category: 'void', stage: 1, tags: ['alpha', 7], minImportance: 0.5, since: '2026-01-01T00:00:00.000Z', limit: 5 })
  assert.deepEqual(filtered.manifest.filters, { category: 'void', stage: 1, tags: ['alpha'], minImportance: 0.5, since: '2026-01-01T00:00:00.000Z', limit: 5 })
  assert.deepEqual(filtered.memories.map(m => m.id), ['mem_001'])
  for (const junk of [undefined, null, 'filters', 42, []]) assert.deepEqual((await sync.exportMemories(junk)).manifest.filters, {})

  // Not signing is this server's own choice
  const unsigned = await sync.exportMemories({}, { sign: false })
  assert.deepEqual([unsigned.manifest.signed, unsigned.manifest.signingWallet, unsigned.memories[0].federation.signer], [false, null, undefined])
})
