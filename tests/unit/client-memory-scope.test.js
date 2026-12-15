// client/src/components/memories/memoryScope.js: scope labels, validation and filtering behind the
// Memories page scope filter, the Inbox tab and the chat space control.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/memoryScope.js')
const themeOnly = (cls) => assert.doesNotMatch(cls, /#|rgb|-(red|green|yellow|amber|blue|purple)-\d/, 'theme classes only')

test('scopeOf and scopeLabel treat a memory without a scope as shared', async () => {
  const { scopeOf, scopeLabel } = await load()
  assert.equal(scopeOf({}), 'shared')
  assert.equal(scopeOf({ scope: 'space:work' }), 'space:work')
  assert.equal(scopeLabel('shared'), 'Shared')
  assert.equal(scopeLabel('space:work'), 'Space: work')
  assert.equal(scopeLabel('person:ana'), 'Person: ana')
  assert.equal(scopeLabel('plugin:knowledge'), 'Plugin: knowledge')
})

test('isScope matches the server rule', async () => {
  const { isScope, isSpaceId } = await load()
  for (const ok of ['shared', 'space:work', 'person:void-abc', 'plugin:knowledge']) assert.equal(isScope(ok), true, ok)
  for (const bad of ['', 'space:', 'room:x', 'space:a b', 'space:x:y']) assert.equal(isScope(bad), false, bad)
  assert.equal(isSpaceId('work'), true)
  assert.equal(isSpaceId('a b'), false)
})

test('filterByScope keeps everything for "all" and exact matches otherwise', async () => {
  const { filterByScope } = await load()
  const list = [{ id: 'a' }, { id: 'b', scope: 'space:work' }]
  assert.deepEqual(filterByScope(list, '').map(m => m.id), ['a', 'b'])
  assert.deepEqual(filterByScope(list, 'shared').map(m => m.id), ['a'])
  assert.deepEqual(filterByScope(list, 'space:work').map(m => m.id), ['b'])
})

test('searchScopesParam names the scopes a page search may see', async () => {
  const { searchScopesParam } = await load()
  assert.equal(searchScopesParam('', [{ scope: 'shared' }, { scope: 'space:work' }, { scope: 'person:ana' }]), 'space:work,person:ana')
  assert.equal(searchScopesParam('space:work', []), 'space:work')
  assert.equal(searchScopesParam('shared', []), '')
})

test('scopeBadgeClass and inbox labels use theme classes', async () => {
  const { scopeBadgeClass, inboxKindLabel } = await load()
  for (const s of ['shared', 'space:work', 'person:ana']) themeOnly(scopeBadgeClass(s))
  assert.equal(inboxKindLabel('model'), 'Model proposal')
  assert.equal(inboxKindLabel('federation'), 'Federation import')
  assert.equal(inboxKindLabel('marketplace'), 'IPFS import')
  assert.equal(inboxKindLabel('x'), 'x')
})

test('a published record has its own inbox kind label', async () => {
  const { inboxKindLabel } = await load()
  assert.equal(inboxKindLabel('record'), 'Published record')
})

test('a canon scope is valid, labelled by its short CID and badged apart', async () => {
  const { isScope, scopeLabel, scopeBadgeClass } = await load()
  const canon = 'canon:bafkreiffpnjpyhcrcmjkszxyjnbd63lvm4hictvujyzfkwx6lkikyrktdy'
  assert.equal(isScope(canon), true)
  assert.equal(isScope('canon:abc'), false)
  assert.equal(scopeLabel(canon), 'Canon: bafkreiffpnj…yrktdy')
  assert.match(scopeBadgeClass(canon), /success/)
})
