// client/src/lib/pluginDirectory.js: what the Discover tab shows of signed listings and reviews.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/pluginDirectory.js')
const { CAPABILITIES } = require('../../server/plugin-loader')

test('every capability the server knows has a line for the install dialog', async () => {
  const { CAPABILITY_INFO } = await load()
  assert.deepEqual(Object.keys(CAPABILITY_INFO).sort(), [...CAPABILITIES].sort())
})

test('capabilities that reach private data come first and unknown ones are marked', async () => {
  const { describeCapabilities } = await load()
  const described = describeCapabilities(['ai', 'notify', 'datasets', 'warp-drive'])
  assert.deepEqual(described.map(c => c.name), ['datasets', 'ai', 'notify', 'warp-drive'])
  assert.equal(described[0].sensitive, true)
  assert.equal(described[3].known, false)
  assert.match(described[3].info, /Not known/)
})

test('an update lists the capabilities the installed version lacks first', async () => {
  const { describeCapabilities } = await load()
  const described = describeCapabilities(['ai', 'datasets', 'notify'], ['notify'])
  assert.deepEqual(described.map(c => [c.name, c.added]), [['notify', true], ['datasets', false], ['ai', false]])
})

test('the confirmation repeats exactly what the dialog showed', async () => {
  const { confirmationFor } = await load()
  const listing = { sha256: 'a'.repeat(64), capabilities: ['ai', 'notify'] }
  const confirmation = confirmationFor('void-plugin-loom', listing)
  assert.deepEqual(confirmation, { name: 'void-plugin-loom', sha256: 'a'.repeat(64), capabilities: ['ai', 'notify'] })
  confirmation.capabilities.push('checkout')
  assert.deepEqual(listing.capabilities, ['ai', 'notify'])
})

test('signer, source and summary labels say who and how, not just a number', async () => {
  const { signerLabel, viaLabel, summaryLines, stars, shortKey } = await load()
  const theirs = { own: false, author: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', via: [{ serverId: 'void-a', name: 'Tee', trustLevel: 'trusted' }, { serverId: 'void-b', name: null, trustLevel: 'seen' }] }
  assert.equal(shortKey(theirs.author), 'GmaD…AEGB')
  assert.equal(signerLabel(theirs), 'Wallet GmaD…AEGB')
  assert.equal(viaLabel(theirs), 'via Tee (trusted), void-b (seen)')
  assert.equal(viaLabel({ ...theirs, via: [{ serverId: 'void-a', name: 'Tee', trustLevel: 'trusted', bound: true }] }), 'via Tee (trusted, its own wallet)')
  assert.equal(signerLabel({ own: true }), 'You')
  assert.equal(viaLabel({ own: true }), 'Signed on this server')
  assert.deepEqual(summaryLines([{ tier: 'trusted', count: 2, mean: 4.5 }, { tier: 'other', count: 1, mean: 1 }]), ['Trusted peers ★4.5 (2)', 'Others ★1.0 (1)'])
  assert.equal(stars(3), '★★★☆☆')
})

test('search looks at name, repository, descriptions and categories', async () => {
  const { matchesSearch } = await load()
  const plugin = { name: 'void-plugin-loom', repository: 'https://github.com/example/void-plugin-loom', catalog: null, listings: [{ description: 'Weaves threads', category: 'media' }] }
  assert.equal(matchesSearch(plugin, ''), true)
  assert.equal(matchesSearch(plugin, 'THREADS'), true)
  assert.equal(matchesSearch(plugin, 'media'), true)
  assert.equal(matchesSearch(plugin, 'audio'), false)
})

test('your statements: a line per statement and what to say about their pins', async () => {
  const { ownStatementLine, statementPinNotice } = await load()
  assert.equal(ownStatementLine({ kind: 'review', name: 'void-plugin-loom', version: '1.0.0', rating: 4 }), 'Review of loom 1.0.0 ★★★★☆')
  assert.equal(ownStatementLine({ kind: 'listing', name: 'void-plugin-loom', version: '1.0.0' }), 'Listing of loom 1.0.0')
  assert.equal(ownStatementLine({ kind: 'retract', name: 'void-plugin-loom', version: null }), 'Retraction of a statement about loom')

  const own = [{ pinned: true }, { pinned: false }]
  assert.equal(statementPinNotice({ available: true, ipfs: true }, []), null)
  assert.equal(statementPinNotice({ available: false, ipfs: true }, own), null)
  assert.equal(statementPinNotice({ available: true, ipfs: false }, own).kind, 'off')
  assert.match(statementPinNotice({ available: true, ipfs: true }, own).text, /^1 of your statements is not pinned/)
  assert.equal(statementPinNotice({ available: true, ipfs: true }, [{ pinned: true }]), null)
})
