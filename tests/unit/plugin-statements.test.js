// Plugin statements (ADR 0023): format v1, the append-only store, the directory view, peer pulls and installs from
// a confirmed listing.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const AdmZip = require('adm-zip')

// User plugins and statements live in a throwaway data directory, never the real one
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-statements-'))
process.env.VOID_DATA_DIR = dataDir
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const { buildStatement, verifyStatement, signingMessage, normalizeRepository, archiveFitsRepository, MAX_STATEMENT_BYTES } = require('../../server/services/plugin-manager/statements/statement-format')
const { createStatementStore } = require('../../server/services/plugin-manager/statements/statement-store')
const { createPluginDirectory } = require('../../server/services/plugin-manager/statements/plugin-directory')
const { buildRecord, canonicalBytes } = require('../../server/services/federation/records/record-format')
const install = require('../../server/services/plugin-manager/install')

const keyOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { author: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const me = keyOf(7)
const alice = keyOf(8)
const bob = keyOf(9)

const REPO = 'https://github.com/example/void-plugin-loom'
const SUBJECT = { name: 'void-plugin-loom', repository: REPO }
const LISTING = {
  archive: 'https://github.com/example/void-plugin-loom/archive/refs/tags/v1.0.0.zip',
  sha256: 'a'.repeat(64),
  description: 'Weaves threads.',
  capabilities: ['notify', 'ai'],
  category: 'media',
  icon: 'box'
}

// Format v1 fixtures: literal bytes, signing message and CIDs. A change that makes them fail is a format break,
// not a test to update.
const FIXTURE_LISTING = '{"author":"GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB","createdAt":"2026-12-13T00:00:00.000Z","kind":"listing","listing":{"archive":"https://github.com/example/void-plugin-loom/archive/refs/tags/v1.0.0.zip","capabilities":["ai","notify"],"category":"media","description":"Weaves threads.","icon":"box","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"rating":null,"sig":"5vnQvHABeHBKmkWdEpBF12G2rLqA2Ybb5bQkrE6nEVfR7JHs1PQhBxTini42qHrJ12UTPB4pow7TMHqXnvCRZEAE","subject":{"name":"void-plugin-loom","repository":"https://github.com/example/void-plugin-loom"},"target":null,"text":null,"type":"void-plugin-statement","v":1,"version":"1.0.0"}'
const FIXTURE_LISTING_MESSAGE = 'void-plugin-statement:v1:67080610397134e79e746f41309d029c3ee1809d0bb2f426c8da7bb9101b9bc6'
const FIXTURE_LISTING_CID = 'bafkreifurysl5tkidyqit3uqrw5sz5k5sym4dbpsepy7prmhogk3zossdm'
const FIXTURE_REVIEW = '{"author":"GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB","createdAt":"2026-12-13T00:00:00.000Z","kind":"review","listing":null,"rating":4,"sig":"v28rF39bRjCj3qJXdijvgsAqTyut2E2F5WTvFVLgNjWeET1A1jYKEohax9NzgseJ2b82ubvJtbuDKrTrQdMuUqy","subject":{"name":"void-plugin-loom","repository":"https://github.com/example/void-plugin-loom"},"target":null,"text":"Held up for a month of daily use.","type":"void-plugin-statement","v":1,"version":"1.0.0"}'
const FIXTURE_REVIEW_CID = 'bafkreih55snw4e4gx7iakmnlsusyeu5drrvfcg6jwnrkbrd2wbmrtua3ga'

let clock = Date.parse('2026-12-13T00:00:00.000Z')
const tick = () => new Date(clock += 1000)

const listingBy = (key, overrides = {}) => buildStatement({ kind: 'listing', author: key.author, createdAt: tick().toISOString(), subject: SUBJECT, version: '1.0.0', listing: LISTING, ...overrides }, key.sign)
const reviewBy = (key, rating, text = 'Solid.', overrides = {}) => buildStatement({ kind: 'review', author: key.author, createdAt: tick().toISOString(), subject: SUBJECT, version: '1.0.0', rating, text, ...overrides }, key.sign)
const retractBy = (key, target, subject = SUBJECT) => buildStatement({ kind: 'retract', author: key.author, createdAt: tick().toISOString(), subject, target }, key.sign)

const tmpStore = (t, options) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statement-store-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return createStatementStore({ dir, ...options })
}

// --- Format ----------------------------------------------------------------------------------------------------

test('format v1 fixtures: bytes, signing message and CIDs', () => {
  const listing = verifyStatement(Buffer.from(FIXTURE_LISTING))
  assert.equal(listing.ok, true)
  assert.equal(listing.cid, FIXTURE_LISTING_CID)
  const { sig, ...unsigned } = listing.statement
  assert.equal(signingMessage(unsigned), FIXTURE_LISTING_MESSAGE)
  const review = verifyStatement(Buffer.from(FIXTURE_REVIEW))
  assert.equal(review.ok, true)
  assert.equal(review.cid, FIXTURE_REVIEW_CID)
  // Building the same statement reproduces the bytes exactly (capabilities sorted, repository normalised)
  const rebuilt = buildStatement({ kind: 'listing', author: me.author, createdAt: '2026-12-13T00:00:00.000Z', subject: { name: 'void-plugin-loom', repository: 'https://GitHub.com/example/void-plugin-loom.git/' }, version: '1.0.0', listing: LISTING }, me.sign)
  assert.equal(rebuilt.bytes.toString(), FIXTURE_LISTING)
})

test('a tampered, re-ordered or oversized statement does not verify', () => {
  assert.match(verifyStatement(Buffer.from(FIXTURE_REVIEW.replace('"rating":4', '"rating":5'))).error, /signature/)
  const reordered = JSON.stringify(JSON.parse(FIXTURE_REVIEW), ['type', 'v', 'kind', 'author', 'createdAt', 'subject', 'name', 'repository', 'version', 'listing', 'rating', 'text', 'target', 'sig'])
  assert.match(verifyStatement(Buffer.from(reordered)).error, /canonical/)
  assert.match(verifyStatement(Buffer.alloc(MAX_STATEMENT_BYTES + 1, 32)).error, /16 KiB/)
  assert.match(verifyStatement(Buffer.from(FIXTURE_REVIEW), FIXTURE_LISTING_CID).error, /CID/)
})

test('a record signature never verifies as a statement: the signing prefixes differ', () => {
  const statement = JSON.parse(FIXTURE_REVIEW)
  const { sig, ...unsigned } = statement
  // Sign the same unsigned bytes under the record prefix
  const forged = me.sign(signingMessage(unsigned).replace('void-plugin-statement:v1:', 'void-record:v1:'))
  assert.match(verifyStatement(canonicalBytes({ ...unsigned, sig: forged })).error, /signature/)
  // And a record is not a statement at all
  const record = buildRecord({ kind: 'publish', author: me.author, createdAt: '2026-12-11T00:00:00.000Z', prev: null, root: null, target: null, memory: { text: 'x', context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' }, note: null }, me.sign)
  assert.match(verifyStatement(record.bytes).error, /exactly the fields/)
})

test('each kind has its exact shape', () => {
  const base = { author: me.author, createdAt: '2026-12-13T00:00:00.000Z', subject: SUBJECT }
  assert.throws(() => buildStatement({ ...base, kind: 'review', version: '1.0.0', rating: 6, text: 'x' }, me.sign), /rating/)
  assert.throws(() => buildStatement({ ...base, kind: 'review', version: '1.0.0', rating: 3, text: null }, me.sign), /needs text/)
  assert.throws(() => buildStatement({ ...base, kind: 'review', version: '1.0.0', rating: 3, text: '   ' }, me.sign), /blank/)
  assert.throws(() => buildStatement({ ...base, kind: 'retract', target: null }, me.sign), /needs target/)
  assert.throws(() => buildStatement({ ...base, kind: 'listing', version: '1.0.0', listing: { ...LISTING, sha256: 'xyz' } }, me.sign), /sha256/)
  assert.throws(() => buildStatement({ ...base, kind: 'listing', version: '1.0.0', listing: { ...LISTING, archive: 'http://insecure.example/x.zip' } }, me.sign), /archive/)
  assert.throws(() => buildStatement({ ...base, subject: { name: 'evil', repository: REPO }, kind: 'review', version: '1.0.0', rating: 3, text: 'x' }, me.sign), /subject.name/)
  assert.throws(() => buildStatement({ ...base, kind: 'listing', version: '1.0.0', listing: LISTING, rating: 4 }, me.sign), /rating null/)
  // camelCase capability names verify; a category stays lower-case
  assert.deepEqual(buildStatement({ ...base, kind: 'listing', version: '1.0.0', listing: { ...LISTING, capabilities: ['chatContext', 'bus'] } }, me.sign).statement.listing.capabilities, ['bus', 'chatContext'])
  assert.throws(() => buildStatement({ ...base, kind: 'listing', version: '1.0.0', listing: { ...LISTING, category: 'Media' } }, me.sign), /category/)
})

test('repositories have one spelling', () => {
  assert.equal(normalizeRepository('https://GitHub.com/a/void-plugin-x.git'), 'https://github.com/a/void-plugin-x')
  assert.equal(normalizeRepository('https://github.com/a/void-plugin-x/'), 'https://github.com/a/void-plugin-x')
  assert.equal(normalizeRepository('http://github.com/a/b'), null)
  assert.equal(normalizeRepository('https://user:pw@github.com/a/b'), null)
  assert.equal(normalizeRepository('https://github.com/a/b?x=1'), null)
})

test('a listing\'s archive must be a file of the repository it names', () => {
  assert.equal(archiveFitsRepository(LISTING.archive, REPO), true)
  assert.equal(archiveFitsRepository('https://codeload.github.com/example/void-plugin-loom/zip/refs/tags/v1.0.0', REPO), true)
  assert.equal(archiveFitsRepository('https://github.com/example/void-plugin-loom-evil/archive/v1.zip', REPO), false)
  assert.equal(archiveFitsRepository('https://github.com/example/void-plugin-loom/../evil/archive/v1.zip', REPO), false)
  assert.equal(archiveFitsRepository('https://evil.example/example/void-plugin-loom/archive/v1.zip', REPO), false)
  assert.equal(archiveFitsRepository('https://codeload.github.com/example/void-plugin-loom/zip/v1', 'https://git.example/example/void-plugin-loom'), false)
  assert.throws(() => listingBy(alice, { listing: { ...LISTING, archive: 'https://github.com/someone/else/archive/v1.zip' } }), /file of subject.repository/)
})

// --- Store -----------------------------------------------------------------------------------------------------

test('the store writes each statement once and adds origins as log lines', async (t) => {
  const store = tmpStore(t)
  const { bytes, cid } = reviewBy(me, 4)
  assert.deepEqual(await store.put(bytes, 'own'), { cid, statement: JSON.parse(bytes), added: true, newOrigin: true })
  assert.equal((await store.put(bytes, 'own')).newOrigin, false)
  assert.equal((await store.put(bytes, 'peer:void-a')).added, false)
  const before = fs.statSync(path.join(store.dir, 'objects', `${cid}.json`)).mtimeMs

  const reread = createStatementStore({ dir: store.dir })
  const [entry] = await reread.list()
  assert.deepEqual(entry.origins.sort(), ['own', 'peer:void-a'])
  assert.equal(fs.statSync(path.join(store.dir, 'objects', `${cid}.json`)).mtimeMs, before)
  assert.equal(fs.readFileSync(path.join(store.dir, 'log.jsonl'), 'utf8').trim().split('\n').length, 2)
  assert.match((await store.put(Buffer.from('{}'), 'own')).error, /Invalid statement/)
})

const freshKey = (() => {
  let seed = 100
  return () => keyOf(seed++)
})()
const otherSubject = (i) => ({ name: `void-plugin-p${i}`, repository: `https://github.com/example/void-plugin-p${i}` })

test('probe: one peer sending one-star reviews from 30 fresh keys keeps 2 unbound authors, and honest peers still get in', async (t) => {
  const store = tmpStore(t, { maxHeld: 20 })
  const results = []
  for (let i = 0; i < 30; i++) results.push(await store.put(reviewBy(freshKey(), 1, 'Bad.').bytes, 'peer:void-sybil'))
  assert.equal(results.filter(r => r.added).length, 2)
  assert.equal(results.filter(r => r.quota).length, 28)
  assert.match(results[29].error, /2 authors not bound/)
  for (const key of [alice, bob]) assert.equal((await store.put(reviewBy(key, 5, 'Good.').bytes, 'peer:void-honest')).added, true)
  assert.deepEqual(await store.counts(), { 'peer:void-sybil': 2, 'peer:void-honest': 2 })
})

test('a peer\'s bound wallets are all taken, beside the allowance for unbound authors', async (t) => {
  const store = tmpStore(t)
  const bound = new Set([alice.author, bob.author, me.author])
  for (const key of [alice, bob, me]) assert.equal((await store.put(reviewBy(key, 4).bytes, 'peer:void-a', { bound })).added, true)
  assert.equal((await store.put(reviewBy(freshKey(), 1).bytes, 'peer:void-a', { bound })).added, true)
  assert.equal((await store.put(reviewBy(freshKey(), 1).bytes, 'peer:void-a', { bound })).added, true)
  assert.equal((await store.put(reviewBy(freshKey(), 1).bytes, 'peer:void-a', { bound })).quota, true)
})

test('a full store evicts the oldest statement of the peer holding the most, never an honest peer\'s', async (t) => {
  const store = tmpStore(t, { maxHeld: 6 })
  const first = reviewBy(alice, 1, 'x', { subject: otherSubject(0) })
  await store.put(first.bytes, 'peer:void-hog')
  for (let i = 1; i < 6; i++) await store.put(reviewBy(alice, 1, 'x', { subject: otherSubject(i) }).bytes, 'peer:void-hog')
  // The honest peer's statement evicts the hog's oldest
  const honest = await store.put(reviewBy(bob, 5, 'Good.').bytes, 'peer:void-honest')
  assert.equal(honest.added, true)
  assert.equal(await store.get(first.cid), null)
  assert.equal(fs.existsSync(path.join(store.dir, 'objects', `${first.cid}.json`)), false)
  assert.deepEqual(await store.counts(), { 'peer:void-hog': 5, 'peer:void-honest': 1 })
  // The hog, still holding the most, cannot push anyone out
  assert.match((await store.put(reviewBy(alice, 1, 'x', { subject: otherSubject(9) }).bytes, 'peer:void-hog')).error, /its share/)
  // The owner's statements are always kept
  assert.equal((await store.put(reviewBy(me, 5).bytes, 'own')).added, true)
  // A reread store sees the same: the drop is in the log
  assert.deepEqual(await createStatementStore({ dir: store.dir }).counts(), { 'peer:void-hog': 5, 'peer:void-honest': 1, own: 1 })
})

test('a peer past its own quota makes room from its oldest; an author past theirs is refused', async (t) => {
  const store = tmpStore(t, { maxPerOrigin: 3, maxPerAuthor: 4 })
  const oldest = reviewBy(alice, 3, 'x', { subject: otherSubject(0) })
  await store.put(oldest.bytes, 'peer:void-a')
  for (let i = 1; i < 4; i++) await store.put(reviewBy(alice, 3, 'x', { subject: otherSubject(i) }).bytes, 'peer:void-a')
  assert.deepEqual(await store.counts(), { 'peer:void-a': 3 })
  assert.equal(await store.get(oldest.cid), null)
  await store.put(reviewBy(alice, 3, 'x', { subject: otherSubject(5) }).bytes, 'peer:void-b')
  assert.match((await store.put(reviewBy(alice, 3, 'x', { subject: otherSubject(6) }).bytes, 'peer:void-b')).error, /by this author/)
})

test('prune drops what blocked or removed peers sent, so it stops counting', async (t) => {
  const store = tmpStore(t, { maxHeld: 3 })
  const shared = reviewBy(alice, 4)
  await store.put(shared.bytes, 'peer:void-bad')
  await store.put(shared.bytes, 'peer:void-good')
  await store.put(reviewBy(bob, 1).bytes, 'peer:void-bad')
  await store.put(reviewBy(me, 5).bytes, 'own')
  assert.equal(await store.prune(origin => origin !== 'peer:void-bad'), 2)
  assert.deepEqual(await store.counts(), { 'peer:void-good': 1, own: 1 })
  assert.deepEqual((await store.get(shared.cid)).origins, ['peer:void-good'])
  assert.deepEqual(await createStatementStore({ dir: store.dir }).counts(), { 'peer:void-good': 1, own: 1 })
})

// --- Directory -------------------------------------------------------------------------------------------------

const PEERS = [
  { serverId: 'void-trusted', endpoint: 'https://t.example', trustLevel: 'trusted', customName: 'Tee' },
  { serverId: 'void-verified', endpoint: 'https://v.example', trustLevel: 'verified' },
  { serverId: 'void-seen', endpoint: 'https://s.example', trustLevel: 'seen' },
  { serverId: 'void-blocked', endpoint: 'https://b.example', trustLevel: 'blocked' },
  { serverId: 'void-relay', endpoint: 'relay://void-relay', trustLevel: 'trusted' }
]

const { signMessage, serverIdFromPublicKey } = require('@clawedcode/federation-bootstrap')
const { buildBinding, verifyBinding } = require('../../server/services/federation/wallet-binding')
const serverIdentity = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  const key = bs58.encode(publicKey)
  return { serverId: serverIdFromPublicKey(key), publicKey: key, sign: (m) => signMessage(m, bs58.encode(secretKey)) }
}
const thisServer = serverIdentity(40)

const makeDirectory = (t, overrides = {}) => {
  const store = tmpStore(t)
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-dir-state-'))
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }))
  const blocked = new Set()
  const installs = []
  const enabled = { wallet: true, federation: true }
  const directory = createPluginDirectory({
    store,
    wallet: { author: () => me.author, holds: (a) => a === me.author, sign: (author, m) => (author === me.author ? me.sign(m) : assert.fail('signed by another wallet')) },
    features: { isEnabled: (id) => enabled[id] },
    peers: { all: () => PEERS },
    fetchPeer: async () => ({ ok: false, status: 0 }),
    isAuthorBlocked: async (a) => blocked.has(a),
    catalog: () => ({ plugins: { 'void-plugin-loom': { repository: `${REPO}.git`, description: 'Shipped.', version: '0.9.0', author: 'ClawedCode' } } }),
    installed: () => [],
    inspectArchive: async () => assert.fail('no archive expected'),
    installFromListing: async (listing) => {
      installs.push(listing)
      return { success: true, plugin: listing.name }
    },
    stateFile: path.join(stateDir, 'state.json'),
    bindingFile: path.join(stateDir, 'wallet-binding.json'),
    server: { identity: () => ({ serverId: thisServer.serverId, publicKey: thisServer.publicKey }), sign: thisServer.sign },
    now: tick,
    ...overrides
  })
  return { directory, store, blocked, installs, enabled, stateFile: path.join(stateDir, 'state.json'), bindingFile: path.join(stateDir, 'wallet-binding.json') }
}

const pluginOf = (view) => view.plugins.find(p => p.name === 'void-plugin-loom')

test('the directory merges the shipped catalog with listings and shows who signed each and how it came', async (t) => {
  const { directory, store } = makeDirectory(t)
  const trustedListing = listingBy(alice)
  await store.put(trustedListing.bytes, 'peer:void-trusted')
  await store.put(trustedListing.bytes, 'peer:void-seen')
  await store.put(listingBy(bob).bytes, 'peer:void-blocked') // only a blocked peer served it: not shown
  const view = await directory.view()
  const plugin = pluginOf(view)
  assert.equal(view.plugins.length, 1) // catalog ".git" spelling is the same subject
  assert.equal(plugin.catalog.description, 'Shipped.')
  assert.equal(plugin.listings.length, 1)
  const [listing] = plugin.listings
  assert.equal(listing.author, alice.author)
  assert.equal(listing.tier, 'trusted')
  assert.deepEqual(listing.via.map(v => [v.serverId, v.trustLevel]), [['void-trusted', 'trusted'], ['void-seen', 'seen']])
  assert.deepEqual(listing.capabilities, ['ai', 'notify'])
  assert.deepEqual(listing.unknownCapabilities, [])
})

test('reviews: one current per author, summarised per trust tier, never as one average', async (t) => {
  const { directory, store } = makeDirectory(t)
  await store.put(reviewBy(alice, 2, 'First try.').bytes, 'peer:void-trusted')
  await store.put(reviewBy(alice, 5, 'After the fix it is great.').bytes, 'peer:void-trusted')
  await store.put(reviewBy(bob, 1).bytes, 'peer:void-verified')
  await directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'Mine.' })
  const plugin = pluginOf(await directory.view())
  assert.deepEqual(plugin.reviews.map(r => [r.tier, r.rating, r.earlier]), [['own', 4, 0], ['trusted', 5, 1], ['verified', 1, 0]])
  assert.deepEqual(plugin.summary, [{ tier: 'own', count: 1, mean: 4 }, { tier: 'trusted', count: 1, mean: 5 }, { tier: 'verified', count: 1, mean: 1 }])
})

test('a retraction withdraws the statement and the author\'s earlier ones; only the author\'s counts', async (t) => {
  const { directory, store } = makeDirectory(t)
  const first = reviewBy(alice, 2)
  const second = reviewBy(alice, 3)
  await store.put(first.bytes, 'peer:void-trusted')
  await store.put(second.bytes, 'peer:void-trusted')
  await store.put(retractBy(bob, second.cid).bytes, 'peer:void-trusted') // not bob's: ignored
  assert.equal(pluginOf(await directory.view()).reviews[0].cid, second.cid)
  await store.put(retractBy(alice, second.cid).bytes, 'peer:void-trusted')
  assert.equal(pluginOf(await directory.view()).reviews.length, 0)
  // A later review counts again
  await store.put(reviewBy(alice, 4).bytes, 'peer:void-trusted')
  assert.deepEqual(pluginOf(await directory.view()).reviews.map(r => r.rating), [4])
})

test('the owner retracts only statements their own wallets signed', async (t) => {
  const { directory, store } = makeDirectory(t)
  const { cid } = await directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'Mine.' })
  const theirs = reviewBy(alice, 3)
  await store.put(theirs.bytes, 'peer:void-trusted')
  await assert.rejects(directory.retract(theirs.cid), { status: 409 })
  const retraction = await directory.retract(cid, { note: 'Changed my mind.' })
  assert.equal(retraction.statement.target, cid)
  await assert.rejects(directory.retract(retraction.cid), { status: 409 })
  const view = await directory.view()
  assert.deepEqual(pluginOf(view).reviews.map(r => r.author), [alice.author])
  assert.deepEqual(view.own.map(s => s.kind), ['retract', 'review'])
})

test('an author blocked on the Records tab is not shown', async (t) => {
  const { directory, store, blocked } = makeDirectory(t)
  await store.put(reviewBy(alice, 1).bytes, 'peer:void-trusted')
  blocked.add(alice.author)
  assert.equal(pluginOf(await directory.view()).reviews.length, 0)
})

test('signing needs the wallet feature and a wallet', async (t) => {
  const { directory, enabled } = makeDirectory(t)
  enabled.wallet = false
  await assert.rejects(directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'x' }), { status: 409, message: /wallet feature is off/ })
  enabled.wallet = true
  await assert.rejects(directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4 }), { status: 400, message: /needs text/ })
  await assert.rejects(directory.publishReview({ name: 'loom', repository: REPO, version: '1.0.0', rating: 4, text: 'x' }), { status: 400 })
})

test('publishing a listing signs what the archive itself declares', async (t) => {
  const { directory } = makeDirectory(t, {
    inspectArchive: async (url) => ({ ok: true, sha256: 'b'.repeat(64), name: 'void-plugin-loom', version: '1.1.0', description: 'From the archive.', capabilities: ['memory', 'ai', 'future-cap'], icon: 'sparkles', warnings: ['a binary'] })
  })
  const { statement, warnings } = await directory.publishListing({ archive: LISTING.archive, repository: `${REPO}/`, note: 'I run it daily.' })
  assert.equal(statement.subject.repository, REPO)
  assert.equal(statement.version, '1.1.0')
  assert.deepEqual(statement.listing.capabilities, ['ai', 'future-cap', 'memory'])
  assert.equal(statement.text, 'I run it daily.')
  assert.deepEqual(warnings, ['a binary'])
  const [listing] = pluginOf(await directory.view()).listings
  assert.deepEqual(listing.unknownCapabilities, ['future-cap'])
  // An archive from another repository is not signed under this one's name
  await assert.rejects(directory.publishListing({ archive: 'https://github.com/someone/else/archive/v1.zip', repository: REPO }), { status: 400, message: /file of the repository/ })
})

test('installing from a listing needs the owner to confirm exactly what was shown', async (t) => {
  const { directory, store, installs } = makeDirectory(t)
  const listing = listingBy(alice)
  await store.put(listing.bytes, 'peer:void-verified')
  await assert.rejects(directory.installListing(listing.cid, undefined), { status: 409 })
  await assert.rejects(directory.installListing(listing.cid, { name: 'void-plugin-loom', sha256: LISTING.sha256, capabilities: ['ai'] }), { status: 409 })
  await assert.rejects(directory.installListing(listing.cid, { name: 'void-plugin-loom', sha256: 'c'.repeat(64), capabilities: ['ai', 'notify'] }), { status: 409 })
  assert.equal(installs.length, 0)
  const result = await directory.installListing(listing.cid, { name: 'void-plugin-loom', sha256: LISTING.sha256, capabilities: ['notify', 'ai'] })
  assert.equal(result.success, true)
  assert.deepEqual(result.listing.via.map(v => v.serverId), ['void-verified'])
  assert.deepEqual(installs, [{ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', archive: LISTING.archive, sha256: LISTING.sha256, capabilities: ['ai', 'notify'], cid: listing.cid, author: alice.author }])
  // A retracted listing cannot be installed
  await store.put(retractBy(alice, listing.cid).bytes, 'peer:void-verified')
  await assert.rejects(directory.installListing(listing.cid, { name: 'void-plugin-loom', sha256: LISTING.sha256, capabilities: ['ai', 'notify'] }), { status: 404 })
})

test('an installed plugin takes a listing only as an update: installed from a listing, same repository, newer version', async (t) => {
  const installedPlugin = { name: 'void-plugin-loom', version: '1.0.0', builtIn: false, capabilities: ['ai'], listing: { cid: FIXTURE_LISTING_CID, author: alice.author, sha256: LISTING.sha256, repository: REPO } }
  const state = { plugins: [installedPlugin] }
  const { directory, store, installs } = makeDirectory(t, {
    installed: () => state.plugins,
    installFromListing: async (listing, options) => {
      installs.push([listing.version, options])
      return { success: true, plugin: listing.name, oldVersion: '1.0.0', newVersion: listing.version }
    }
  })
  const same = listingBy(alice)
  const newer = listingBy(bob, { version: '1.1.0', listing: { ...LISTING, archive: `${REPO}/archive/refs/tags/v1.1.0.zip`, sha256: 'e'.repeat(64), capabilities: ['ai', 'notify', 'secrets'] } })
  await store.put(same.bytes, 'peer:void-trusted')
  await store.put(newer.bytes, 'peer:void-trusted')
  const listings = pluginOf(await directory.view()).listings
  const byCid = Object.fromEntries(listings.map(l => [l.cid, l]))
  assert.equal(byCid[same.cid].update, false)
  assert.equal(byCid[newer.cid].update, true)
  assert.deepEqual(byCid[newer.cid].addedCapabilities, ['notify', 'secrets'])
  const confirmNewer = { name: 'void-plugin-loom', sha256: 'e'.repeat(64), capabilities: ['ai', 'notify', 'secrets'] }
  await assert.rejects(directory.installListing(same.cid, { name: 'void-plugin-loom', sha256: LISTING.sha256, capabilities: ['ai', 'notify'] }), { status: 409, message: /not a newer version/ })
  await assert.rejects(directory.installListing(newer.cid, { ...confirmNewer, capabilities: ['ai', 'notify'] }), { status: 409 })
  const result = await directory.installListing(newer.cid, confirmNewer)
  assert.deepEqual(result.listing.addedCapabilities, ['notify', 'secrets'])
  assert.deepEqual(installs, [['1.1.0', { update: true }]])
  // Installed from elsewhere (no listing): no listing installs or updates it
  state.plugins = [{ ...installedPlugin, listing: null }]
  assert.equal(pluginOf(await directory.view()).listings.every(l => !l.update), true)
  await assert.rejects(directory.installListing(newer.cid, confirmNewer), { status: 409, message: /another source/ })
  // A listing of another repository never updates it
  state.plugins = [{ ...installedPlugin, listing: { ...installedPlugin.listing, repository: 'https://github.com/example/other' } }]
  assert.equal(pluginOf(await directory.view()).listings.every(l => !l.update), true)
})

test('a pull asks verified and trusted peers with a direct address, and keeps only statements that verify', async (t) => {
  const asked = []
  const answers = {
    'void-trusted': { ok: true, data: { statements: [reviewBy(alice, 5).bytes.toString(), FIXTURE_REVIEW.replace('"rating":4', '"rating":5'), 42] } },
    'void-verified': { ok: false, status: 404 }
  }
  const { directory, store, blocked } = makeDirectory(t, {
    fetchPeer: async (peer, p, options) => {
      asked.push([peer.serverId, p, options.maxBytes > 0])
      return answers[peer.serverId]
    }
  })
  blocked.add(bob.author)
  answers['void-trusted'].data.statements.push(reviewBy(bob, 1).bytes.toString())
  const result = await directory.pull()
  const routes = ['/api/federation/wallet-binding', '/api/federation/plugin-statements']
  assert.deepEqual(asked, ['void-trusted', 'void-verified'].flatMap(id => routes.map(route => [id, route, true])))
  assert.deepEqual(result.peers['void-trusted'], { at: result.peers['void-trusted'].at, ok: true, received: 1, rejected: 2, skipped: 1, refused: 0, dropped: 0, wallets: [] })
  assert.deepEqual(result.peers['void-verified'], { at: result.peers['void-verified'].at, ok: false, error: 'HTTP 404', wallets: [], dropped: 0 })
  const held = await store.list()
  assert.equal(held.length, 1)
  assert.deepEqual(held[0].origins, ['peer:void-trusted'])
  assert.equal((await directory.view()).peers['void-trusted'].received, 1)
})

test('a pull drops what blocked and removed peers sent before asking anyone', async (t) => {
  const { directory, store } = makeDirectory(t, { fetchPeer: async () => ({ ok: true, data: { statements: [] } }) })
  await store.put(reviewBy(alice, 1).bytes, 'peer:void-blocked')
  await store.put(reviewBy(bob, 1).bytes, 'peer:void-gone')
  await store.put(reviewBy(me, 5).bytes, 'peer:void-trusted')
  const result = await directory.pull()
  assert.equal(result.pruned, 2)
  assert.deepEqual(await store.counts(), { 'peer:void-trusted': 1 })
})

test('a pull takes the authors the peer\'s binding binds to it, and only two others', async (t) => {
  const peerServer = serverIdentity(41)
  const peer = { serverId: peerServer.serverId, endpoint: 'https://bound.example', trustLevel: 'trusted', publicKey: peerServer.publicKey }
  const binding = buildBinding({ serverId: peer.serverId, serverKey: peer.publicKey, wallets: [alice.author, bob.author, me.author], createdAt: tick().toISOString(), signServer: peerServer.sign, signWallet: (w, m) => [alice, bob, me].find(k => k.author === w).sign(m) })
  const statements = [alice, bob, me, freshKey(), freshKey(), freshKey()].map(k => reviewBy(k, 3).bytes.toString())
  const { directory, store } = makeDirectory(t, {
    peers: { all: () => [peer] },
    fetchPeer: async (p, route) => (route === '/api/federation/wallet-binding' ? { ok: true, data: { binding } } : { ok: true, data: { statements } })
  })
  const result = (await directory.pull()).peers[peer.serverId]
  assert.equal(result.received, 5)
  assert.equal(result.refused, 1)
  assert.deepEqual(result.wallets, binding.wallets)
  assert.equal((await store.list()).length, 5)
  const reviews = pluginOf(await directory.view()).reviews
  assert.deepEqual(reviews.filter(r => r.via[0]?.bound).map(r => r.author).sort(), [alice.author, bob.author].sort())
  // A binding signed by another server's key binds nothing
  const forged = { ...binding, serverId: thisServer.serverId, serverKey: thisServer.publicKey }
  const second = makeDirectory(t, {
    peers: { all: () => [peer] },
    fetchPeer: async (p, route) => (route === '/api/federation/wallet-binding' ? { ok: true, data: { binding: forged } } : { ok: true, data: { statements } })
  })
  const refusedResult = (await second.directory.pull()).peers[peer.serverId]
  assert.deepEqual(refusedResult.wallets, [])
  assert.match(refusedResult.bindingError, /not signed by this peer/)
  assert.equal(refusedResult.received, 2)
})

test('probe: a peer that binds 8 new wallets on every pull never holds more than its current 8 and 2 others', async (t) => {
  const peerServer = serverIdentity(42)
  const peer = { serverId: peerServer.serverId, endpoint: 'https://rotate.example', trustLevel: 'trusted', publicKey: peerServer.publicKey }
  let round = []
  const { directory, store } = makeDirectory(t, {
    peers: { all: () => [peer] },
    fetchPeer: async (p, route) => {
      if (route === '/api/federation/wallet-binding') {
        round = Array.from({ length: 8 }, () => freshKey())
        const binding = buildBinding({ serverId: peer.serverId, serverKey: peer.publicKey, wallets: round.map(k => k.author), createdAt: tick().toISOString(), signServer: peerServer.sign, signWallet: (w, m) => round.find(k => k.author === w).sign(m) })
        return { ok: true, data: { binding } }
      }
      return { ok: true, data: { statements: round.map(k => reviewBy(k, 1, 'Bad.').bytes.toString()) } }
    }
  })
  const authorsHeld = async () => new Set((await store.list()).filter(e => e.origins.includes(`peer:${peer.serverId}`)).map(e => e.statement.author)).size
  for (let pull = 0; pull < 5; pull++) {
    await directory.pull()
    assert.ok(await authorsHeld() <= 10, `pull ${pull}: ${await authorsHeld()} authors`)
  }
  assert.equal(await authorsHeld(), 10)
  // The current 8 are the bound ones; the 2 kept besides are the newest of the rest
  const held = (await store.list()).map(e => e.statement.author)
  assert.ok(round.every(k => held.includes(k.author)))
  // Of the 8 summarised voices this could have been, the peer is one voice, and its unbound authors at most one more
  assert.deepEqual(pluginOf(await directory.view()).summary, [{ tier: 'trusted', count: 2, mean: 1 }])
})

test('one server, one voice: a peer\'s bound wallets count once, its other authors at most once more', async (t) => {
  const peerServer = serverIdentity(43)
  const peer = { serverId: peerServer.serverId, endpoint: 'https://voices.example', trustLevel: 'trusted', publicKey: peerServer.publicKey }
  const binding = buildBinding({ serverId: peer.serverId, serverKey: peer.publicKey, wallets: [alice.author, bob.author], createdAt: tick().toISOString(), signServer: peerServer.sign, signWallet: (w, m) => [alice, bob].find(k => k.author === w).sign(m) })
  const older = reviewBy(alice, 2, 'Meh.')
  const newer = reviewBy(bob, 5, 'Great.')
  const others = [reviewBy(freshKey(), 1, 'x'), reviewBy(freshKey(), 3, 'y')]
  const { directory } = makeDirectory(t, {
    peers: { all: () => [peer] },
    fetchPeer: async (p, route) => (route === '/api/federation/wallet-binding'
      ? { ok: true, data: { binding } }
      : { ok: true, data: { statements: [older, newer, ...others].map(r => r.bytes.toString()) } })
  })
  await directory.pull()
  await directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'Mine.' })
  const plugin = pluginOf(await directory.view())
  assert.equal(plugin.reviews.length, 5)
  const counted = plugin.reviews.filter(r => r.counted).map(r => r.cid)
  assert.deepEqual(counted.filter(c => c !== plugin.reviews.find(r => r.own).cid).sort(), [newer.cid, others[1].cid].sort())
  assert.deepEqual(plugin.summary, [{ tier: 'own', count: 1, mean: 4 }, { tier: 'trusted', count: 2, mean: 4 }])
})

test('a binding that cannot be fetched keeps the wallets of the last one', async (t) => {
  const peerServer = serverIdentity(44)
  const peer = { serverId: peerServer.serverId, endpoint: 'https://flaky.example', trustLevel: 'trusted', publicKey: peerServer.publicKey }
  const binding = buildBinding({ serverId: peer.serverId, serverKey: peer.publicKey, wallets: [alice.author, bob.author, me.author], createdAt: tick().toISOString(), signServer: peerServer.sign, signWallet: (w, m) => [alice, bob, me].find(k => k.author === w).sign(m) })
  let up = true
  const statements = [alice, bob, me].map(k => reviewBy(k, 4).bytes.toString())
  const { directory, store } = makeDirectory(t, {
    peers: { all: () => [peer] },
    fetchPeer: async (p, route) => (route === '/api/federation/wallet-binding' ? (up ? { ok: true, data: { binding } } : { ok: false, status: 503 }) : { ok: true, data: { statements } })
  })
  await directory.pull()
  up = false
  const result = (await directory.pull()).peers[peer.serverId]
  assert.deepEqual(result.wallets, binding.wallets)
  assert.equal(result.dropped, 0)
  assert.equal((await store.list()).length, 3)
})

test('this server binds the wallets that signed its statements, and signs again only when they change', async (t) => {
  const { directory } = makeDirectory(t)
  assert.equal(await directory.ownBinding(), null)
  await directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'Mine.' })
  const binding = await directory.ownBinding()
  assert.deepEqual(verifyBinding(binding, { serverId: thisServer.serverId, publicKey: thisServer.publicKey }).wallets, [me.author])
  assert.deepEqual(await directory.ownBinding(), binding)
})

test('a held wallet that cannot sign is left out once, not signed again on every request', async (t) => {
  let serverSigns = 0
  const { directory, store, bindingFile } = makeDirectory(t, {
    wallet: { author: () => me.author, holds: (a) => a === me.author || a === alice.author, sign: (author, m) => (author === me.author ? me.sign(m) : assert.fail('cannot sign')) },
    server: { identity: () => ({ serverId: thisServer.serverId, publicKey: thisServer.publicKey }), sign: (m) => { serverSigns++; return thisServer.sign(m) } }
  })
  await store.put(reviewBy(alice, 3).bytes, 'own')
  await directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'Mine.' })
  const first = await directory.ownBinding()
  assert.deepEqual(first.wallets, [me.author])
  const written = fs.statSync(bindingFile).mtimeMs
  assert.deepEqual(await directory.ownBinding(), first)
  assert.deepEqual(await directory.ownBinding(), first)
  assert.equal(serverSigns, 1)
  assert.equal(fs.statSync(bindingFile).mtimeMs, written)
})

test('a pull with federation off is refused', async (t) => {
  const { directory, enabled } = makeDirectory(t)
  enabled.federation = false
  await assert.rejects(directory.pull(), { status: 409 })
})

test('peers are served only statements this server\'s wallets signed', async (t) => {
  const { directory, store } = makeDirectory(t)
  await directory.publishReview({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', rating: 4, text: 'Mine.' })
  await store.put(reviewBy(alice, 3).bytes, 'peer:void-trusted')
  const served = await directory.ownStatements()
  assert.equal(served.length, 1)
  assert.equal(JSON.parse(served[0]).author, me.author)
  assert.equal(verifyStatement(Buffer.from(served[0])).ok, true)
})

// --- Install from a listing ------------------------------------------------------------------------------------

const zipOf = (manifest) => {
  const zip = new AdmZip()
  zip.addFile('void-plugin-loom-1.0.0/manifest.json', Buffer.from(JSON.stringify(manifest)))
  zip.addFile('void-plugin-loom-1.0.0/index.js', Buffer.from('module.exports = () => {}\n'))
  return zip.toBuffer()
}
const fakeDownload = (bytes) => async (url, dest) => {
  fs.writeFileSync(dest, bytes)
  return { success: true }
}
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const MANIFEST = { name: 'void-plugin-loom', version: '1.0.0', capabilities: ['ai'], nav: { icon: 'box' } }
const listingFor = (bytes, overrides = {}) => ({ name: 'void-plugin-loom', repository: REPO, version: '1.0.0', archive: LISTING.archive, sha256: sha(bytes), capabilities: ['ai', 'notify'], cid: FIXTURE_LISTING_CID, author: alice.author, ...overrides })
const pluginDir = () => path.join(dataDir, 'plugins', 'void-plugin-loom')
const leftovers = () => fs.readdirSync(path.join(dataDir, 'plugins')).filter(n => n.startsWith('.'))

test('an archive that does not hash to the listing\'s SHA-256 is refused before it is extracted', async (t) => {
  t.mock.method(console, 'log', () => {})
  const bytes = zipOf(MANIFEST)
  const result = await install.installFromListing(listingFor(bytes, { sha256: 'd'.repeat(64) }), { download: fakeDownload(bytes) })
  assert.equal(result.success, false)
  assert.match(result.error, /SHA-256/)
  assert.equal(fs.existsSync(pluginDir()), false)
  assert.deepEqual(leftovers(), [])
})

test('a plugin that asks for more than the listing showed, or is another plugin or version, is refused', async (t) => {
  t.mock.method(console, 'log', () => {})
  const cases = [
    [{ ...MANIFEST, capabilities: ['ai', 'checkout'] }, /checkout/],
    [{ ...MANIFEST, name: 'void-plugin-other' }, /names "void-plugin-other"/],
    [{ ...MANIFEST, version: '1.0.1' }, /version 1.0.1/]
  ]
  for (const [manifest, error] of cases) {
    const bytes = zipOf(manifest)
    const result = await install.installFromListing(listingFor(bytes), { download: fakeDownload(bytes) })
    assert.equal(result.success, false)
    assert.match(result.error, error)
    assert.equal(fs.existsSync(pluginDir()), false)
  }
  assert.deepEqual(leftovers(), [])
})

test('a matching archive installs into data/plugins with the listing it came from', async (t) => {
  t.mock.method(console, 'log', () => {})
  const bytes = zipOf(MANIFEST)
  const result = await install.installFromListing(listingFor(bytes), { download: fakeDownload(bytes) })
  assert.equal(result.success, true, result.error)
  assert.equal(fs.existsSync(path.join(pluginDir(), 'manifest.json')), true)
  const { loadConfig } = require('../../server/services/plugin-manager/config')
  assert.deepEqual(loadConfig()['void-plugin-loom'].listing, { cid: FIXTURE_LISTING_CID, author: alice.author, sha256: sha(bytes), repository: REPO })
  assert.deepEqual(leftovers(), [])
  const again = await install.installFromListing(listingFor(bytes), { download: fakeDownload(bytes) })
  assert.match(again.error, /already installed/)
})

test('a plugin installed from a listing updates only from a confirmed listing, keeping its data, never from GitHub', async (t) => {
  t.mock.method(console, 'log', () => {})
  const { loadConfig } = require('../../server/services/plugin-manager/config')
  const updates = require('../../server/services/plugin-manager/updates')
  fs.mkdirSync(path.join(pluginDir(), 'data'), { recursive: true })
  fs.writeFileSync(path.join(pluginDir(), 'data', 'keep.txt'), 'mine')
  // The plain update path refuses it without asking GitHub
  t.mock.method(globalThis, 'fetch', async () => assert.fail('no request to GitHub'))
  const plain = await updates.updatePlugin('void-plugin-loom')
  assert.equal(plain.success, false)
  assert.match(plain.error, /signed listing/)
  const check = await updates.checkPluginUpdate('void-plugin-loom')
  assert.equal(check.hasUpdate, false)
  assert.equal(check.fromListing, true)

  // A newer archive asking for a capability its listing did not show is refused, and nothing changes
  const v11 = { ...MANIFEST, version: '1.1.0', capabilities: ['ai', 'secrets'] }
  const bytes = zipOf(v11)
  const refused = await install.installFromListing(listingFor(bytes, { version: '1.1.0', capabilities: ['ai'] }), { update: true, download: fakeDownload(bytes) })
  assert.match(refused.error, /secrets/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir(), 'manifest.json'))).version, '1.0.0')

  const updated = await install.installFromListing(listingFor(bytes, { version: '1.1.0', capabilities: ['ai', 'secrets'], cid: FIXTURE_REVIEW_CID }), { update: true, download: fakeDownload(bytes) })
  assert.equal(updated.success, true, updated.error)
  assert.equal(updated.newVersion, '1.1.0')
  assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir(), 'manifest.json'))).version, '1.1.0')
  assert.equal(fs.readFileSync(path.join(pluginDir(), 'data', 'keep.txt'), 'utf8'), 'mine')
  const cfg = loadConfig()['void-plugin-loom']
  assert.equal(cfg.listing.cid, FIXTURE_REVIEW_CID)
  assert.equal(cfg.installedVersion, '1.1.0')
  assert.equal(cfg.enabled, true)
  assert.deepEqual(leftovers(), [])
})

test('inspecting an archive reads its manifest and removes the download', async (t) => {
  t.mock.method(console, 'log', () => {})
  const bytes = zipOf({ ...MANIFEST, capabilities: ['notify', 'ai', 'ai', 7] })
  const result = await install.inspectArchive(LISTING.archive, { download: fakeDownload(bytes) })
  assert.equal(result.ok, true)
  assert.equal(result.sha256, sha(bytes))
  assert.deepEqual(result.capabilities, ['ai', 'notify'])
  assert.deepEqual(leftovers(), [])
})

test('extraction refuses a zip with too many entries or too many uncompressed bytes before writing anything', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-caps-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const zip = new AdmZip()
  zip.addFile('p/a.txt', Buffer.alloc(4000, 0))
  zip.addFile('p/b.txt', Buffer.from('b'))
  const file = path.join(dir, 'x.zip')
  zip.writeZip(file)
  const out = path.join(dir, 'out')
  fs.mkdirSync(out)
  assert.match(install.extractZip(file, out, { maxEntries: 1 }).error, /2 entries/)
  assert.match(install.extractZip(file, out, { maxBytes: 1000 }).error, /unpacks to 4001 bytes/)
  assert.deepEqual(fs.readdirSync(out), [])
  assert.equal(install.extractZip(file, out).extractedDir, 'p')
})

test('a listing archive is fetched over https only, never from or redirected to a non-public address', async (t) => {
  const { downloadPublicFile } = require('../../server/services/plugin-manager/releases')
  const { Readable } = require('stream')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-download-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const dest = path.join(dir, 'a.zip')
  const asked = []
  const reply = (statusCode, headers = {}, body = '') => Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })
  const routes = {
    'https://ok.example/a.zip': () => reply(200, {}, 'zip bytes'),
    'https://hop.example/a.zip': () => reply(302, { location: 'https://ok.example/a.zip' }),
    'https://downgrade.example/a.zip': () => reply(302, { location: 'http://ok.example/a.zip' }),
    'https://inward.example/a.zip': () => reply(301, { location: 'https://10.0.0.5/a.zip' }),
    'https://loop.example/a.zip': () => reply(302, { location: 'https://loop.example/a.zip' }),
    'https://rebind.example/a.zip': () => Promise.reject(Object.assign(new Error('rebind.example resolves to a non-public address (127.0.0.1)'), { code: 'ENOTPUBLIC' }))
  }
  const get = async (url) => {
    asked.push(url)
    return routes[url]()
  }
  const fetchOne = (url) => downloadPublicFile(url, dest, { get })
  assert.equal((await fetchOne('https://hop.example/a.zip')).success, true)
  assert.equal(fs.readFileSync(dest, 'utf8'), 'zip bytes')
  assert.match((await fetchOne('http://ok.example/a.zip')).error, /Only https/)
  assert.match((await fetchOne('https://downgrade.example/a.zip')).error, /Only https/)
  assert.match((await fetchOne('https://inward.example/a.zip')).error, /10\.0\.0\.5 is not a public address/)
  assert.match((await fetchOne('https://127.0.0.1/a.zip')).error, /not a public address/)
  assert.match((await fetchOne('https://localhost/a.zip')).error, /not a public address/)
  assert.match((await fetchOne('https://loop.example/a.zip')).error, /redirects/)
  assert.match((await fetchOne('https://rebind.example/a.zip')).error, /non-public address/)
  assert.equal(asked.some(u => /10\.0\.0\.5|127\.0\.0\.1|localhost|^http:/.test(u)), false)
})

// --- Peer route ------------------------------------------------------------------------------------------------

test('GET /api/federation/wallet-binding answers a peer past the trust gate only', async (t) => {
  const express = require('express')
  const { listen } = require('./helpers/http-server')
  const { errorHandler } = require('../../server/middleware/error-handler')
  const directory = require('../../server/services/plugin-manager/statements/plugin-directory').getPluginDirectory()
  const routes = require('../../server/routes/federation/wallet-binding')
  t.mock.method(directory, 'ownBinding', async () => ({ type: 'void-wallet-binding' }))
  const serve = async (auth) => {
    const app = express()
    app.use((req, res, next) => { req.federationAuth = auth; next() })
    app.use('/api/federation', routes)
    app.use(errorHandler)
    const { url } = await listen(app, t)
    return fetch(`${url}/api/federation/wallet-binding`)
  }
  const refused = await serve({ role: 'peer', isLocal: false })
  assert.ok([400, 401, 403].includes(refused.status), String(refused.status))
  assert.equal(directory.ownBinding.mock.calls.length, 0)
  const passes = await serve({ role: 'peer', isLocal: true })
  assert.deepEqual(await passes.json(), { success: true, binding: { type: 'void-wallet-binding' } })
})

test('GET /api/federation/plugin-statements serves own statements to a peer past the trust gate only', async (t) => {
  const express = require('express')
  const { listen } = require('./helpers/http-server')
  const { errorHandler } = require('../../server/middleware/error-handler')
  const directory = require('../../server/services/plugin-manager/statements/plugin-directory').getPluginDirectory()
  const routes = require('../../server/routes/federation/plugin-statements')
  t.mock.method(directory, 'ownStatements', async () => [FIXTURE_REVIEW])
  const serve = async (auth) => {
    const app = express()
    app.use((req, res, next) => { req.federationAuth = auth; next() })
    app.use('/api/federation', routes)
    app.use(errorHandler)
    const { url } = await listen(app, t)
    return fetch(`${url}/api/federation/plugin-statements`)
  }
  // A bare peer carries no signed proof
  const refused = await serve({ role: 'peer', isLocal: false })
  assert.ok([400, 401, 403].includes(refused.status), String(refused.status))
  assert.equal(directory.ownStatements.mock.calls.length, 0)
  const passes = await serve({ role: 'peer', isLocal: true })
  assert.equal(passes.status, 200)
  assert.deepEqual(await passes.json(), { success: true, statements: [FIXTURE_REVIEW] })
})
