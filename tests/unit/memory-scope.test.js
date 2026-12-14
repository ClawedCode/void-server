// Memory scopes: shared plus named space:/person:/plugin: scopes, validation and the active-scope rule.
const test = require('node:test')
const assert = require('node:assert/strict')

const scope = require('../../server/services/memory-scope')

test('shared is the default scope, also for memories saved before scopes existed', () => {
  assert.equal(scope.SHARED, 'shared')
  assert.equal(scope.scopeOf({}), 'shared')
  assert.equal(scope.scopeOf({ scope: null }), 'shared')
  assert.equal(scope.scopeOf({ properties: { id: 'm1' } }), 'shared')
  assert.equal(scope.scopeOf({ scope: 'space:work' }), 'space:work')
  assert.equal(scope.scopeOf({ properties: { scope: 'person:ana' } }), 'person:ana')
})

test('isScope accepts shared, space:<id>, person:<id> and plugin:<name> only', () => {
  for (const ok of ['shared', 'space:work', 'person:void-abc123', 'space:a.b_c-d', 'person:ana@peer', 'plugin:knowledge']) {
    assert.equal(scope.isScope(ok), true, ok)
  }
  for (const bad of ['', 'Shared', 'space:', 'space: x', 'room:x', 'space:x:y', 'space:-x', 'person:a/b', 'plugin:', 'plugins:x', `space:${'x'.repeat(65)}`, null, 7, ['shared']]) {
    assert.equal(scope.isScope(bad), false, String(bad))
  }
})

test('activeScopes always includes shared, drops repeats and rejects bad or too many scopes', () => {
  assert.deepEqual(scope.activeScopes(), ['shared'])
  assert.deepEqual(scope.activeScopes([]), ['shared'])
  assert.deepEqual(scope.activeScopes(['space:work', 'shared', 'space:work', 'person:ana']), ['shared', 'space:work', 'person:ana'])
  assert.throws(() => scope.activeScopes(['space:work', 'bogus']), (err) => err.status === 400 && /bogus/.test(err.message))
  assert.throws(() => scope.activeScopes('space:work'), (err) => err.status === 400)
  const many = Array.from({ length: scope.MAX_ACTIVE_SCOPES + 1 }, (_, i) => `space:s${i}`)
  assert.throws(() => scope.activeScopes(many), (err) => err.status === 400 && /at most/.test(err.message))
})

test('parseScopeList reads a comma-separated query value or an array', () => {
  assert.deepEqual(scope.parseScopeList(undefined), ['shared'])
  assert.deepEqual(scope.parseScopeList(''), ['shared'])
  assert.deepEqual(scope.parseScopeList('space:work, person:ana'), ['shared', 'space:work', 'person:ana'])
  assert.deepEqual(scope.parseScopeList(['space:work']), ['shared', 'space:work'])
  assert.throws(() => scope.parseScopeList('space:work,<x>'), (err) => err.status === 400)
  assert.throws(() => scope.parseScopeList({ a: 1 }), (err) => err.status === 400)
})

test('isVisible lets through shared memories and memories in an active scope', () => {
  const active = scope.activeScopes(['space:work'])
  assert.equal(scope.isVisible({ id: 'a' }, active), true)
  assert.equal(scope.isVisible({ scope: 'space:work' }, active), true)
  assert.equal(scope.isVisible({ scope: 'space:home' }, active), false)
  assert.equal(scope.isVisible({ scope: 'person:ana' }, active), false)
  // A malformed stored scope is never treated as shared
  assert.equal(scope.isVisible({ scope: '' }, active), false)
  assert.equal(scope.isVisible({ scope: 'space:home' }), false, 'no active scopes means shared only')
})

test('scopeFilter is the Cypher predicate every recall query uses', () => {
  assert.equal(scope.scopeFilter('m'), "coalesce(m.scope, 'shared') IN $scopes")
  assert.equal(scope.scopeFilter('node'), "coalesce(node.scope, 'shared') IN $scopes")
  assert.equal(scope.SHARED_ONLY('m'), "coalesce(m.scope, 'shared') = 'shared'")
  assert.throws(() => scope.scopeFilter('m) OR true //'), /variable/)
})

test('a chat space gives the chat its active scopes and the default scope for new memories', () => {
  assert.deepEqual(scope.chatScopes({ space: 'work' }), ['shared', 'space:work'])
  assert.deepEqual(scope.chatScopes({}), ['shared'])
  assert.deepEqual(scope.chatScopes(null), ['shared'])
  assert.equal(scope.chatWriteScope({ space: 'work' }), 'space:work')
  assert.equal(scope.chatWriteScope({ space: null }), 'shared')
  assert.equal(scope.isSpaceId('work-1'), true)
  assert.equal(scope.isSpaceId('work:1'), false)
  assert.equal(scope.isSpaceId(''), false)
})

test('parseScope validates one scope for writes', () => {
  assert.equal(scope.parseScope(undefined), 'shared')
  assert.equal(scope.parseScope('space:work'), 'space:work')
  assert.throws(() => scope.parseScope('nope'), (err) => err.status === 400 && /scope/.test(err.message))
})

test('pluginScope names a plugin\'s own scope by its short name', () => {
  assert.equal(scope.pluginScope('void-plugin-knowledge'), 'plugin:knowledge')
  assert.equal(scope.pluginScope('void-plugin-my_tool'), 'plugin:my_tool')
  assert.throws(() => scope.pluginScope('void-plugin-'), /No memory scope/)
  assert.equal(scope.parseScope('plugin:knowledge'), 'plugin:knowledge')
  assert.deepEqual(scope.activeScopes(['plugin:knowledge']), ['shared', 'plugin:knowledge'])
})
