// client/src/components/plugins/connectionsView.js: what the Plugins page Connections tab and the chat debug view
// show for chat context runs and plugin bus links.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/plugins/connectionsView.js')

test('runSummary labels each outcome with tokens, cut, time and error code', async () => {
  const { runSummary } = await load()
  assert.deepEqual(runSummary(null), { label: 'not run yet', className: 'badge-secondary', detail: '' })
  assert.deepEqual(runSummary({ status: 'sent', tokens: 40, truncated: true, durationMs: 12 }),
    { label: 'sent', className: 'badge-success', detail: '40 tok · cut to fit · 12 ms' })
  assert.equal(runSummary({ status: 'timeout', durationMs: 1500 }).label, 'timed out')
  assert.equal(runSummary({ status: 'error', error: 'ENOENT' }).detail, 'ENOENT')
  assert.equal(runSummary({ status: 'new-thing' }).label, 'new-thing')
})

test('groupProviders groups by plugin in name order', async () => {
  const { groupProviders } = await load()
  const groups = groupProviders([
    { plugin: 'void-plugin-z', inTree: false, allowed: false, id: 'a' },
    { plugin: 'void-plugin-a', inTree: true, allowed: true, id: 'b' },
    { plugin: 'void-plugin-z', inTree: false, allowed: false, id: 'c' }
  ])
  assert.deepEqual(groups.map(g => [g.plugin, g.providers.map(p => p.id)]), [['void-plugin-a', ['b']], ['void-plugin-z', ['a', 'c']]])
})

test('bus links: label, state and counters', async () => {
  const { linkLabel, linkState, linkCounters } = await load()
  const request = { kind: 'request', source: 'void-plugin-livecode', target: 'void-plugin-cards', name: 'render', declared: true, live: true, calls: 3, errors: 1, dropped: 0, lastError: 'timeout' }
  const event = { kind: 'event', source: 'void-plugin-livecode', target: 'void-plugin-discord', name: 'session-opened', declared: true, live: false, calls: 1, errors: 0, dropped: 2 }
  assert.equal(linkLabel(request), 'livecode → cards.render')
  assert.equal(linkLabel(event), 'livecode.session-opened → discord')
  assert.equal(linkState(request).label, 'live')
  assert.equal(linkState(event).label, 'not listening')
  assert.equal(linkState({ ...request, declared: false }).label, 'not provided')
  assert.match(linkState({ ...event, declared: false }).hint, /livecode is not loaded or does not emit session-opened/)
  assert.equal(linkCounters(request), '3 calls · 1 error (timeout)')
  assert.equal(linkCounters(event), '1 delivery · 2 dropped')
})
