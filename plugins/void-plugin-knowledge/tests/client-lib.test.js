// client/lib/knowledge.js: the labels the Knowledge page shows for sources, revisions, changes and search results.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/knowledge.js')
const wiki = { kind: 'wikipedia', lang: 'en', url: 'https://en.wikipedia.org/wiki/Neo4j' }
const page = { kind: 'page', url: 'https://docs.example.org/guide' }

test('labels a source by kind and a revision by Wikipedia id or retrieval day', async () => {
  const { kindLabel, revisionLabel, isUrlInput } = await load()
  assert.equal(kindLabel(wiki), 'Wikipedia en')
  assert.equal(kindLabel(page), 'docs.example.org')
  assert.equal(kindLabel({ kind: 'page', url: 'not a url' }), 'Page')
  assert.equal(revisionLabel(wiki, { revisionId: 42, retrievedAt: '2026-12-13T10:00:00Z' }), 'Revision 42 · retrieved 2026-12-13')
  assert.equal(revisionLabel(page, { revisionId: null, retrievedAt: '2026-12-13T10:00:00Z' }), 'Retrieved 2026-12-13')
  assert.equal(
    revisionLabel(page, { revisionId: null, revisionTimestamp: '2026-12-01T08:00:00.000Z', retrievedAt: '2026-12-13T10:00:00Z' }),
    'Last modified 2026-12-01 · retrieved 2026-12-13'
  )
  assert.equal(isUrlInput(' https://x.org/a'), true)
  assert.equal(isUrlInput('Graph database'), false)
})

test('summarises a refresh, not a first revision, leaving out what did not happen', async () => {
  const { changeSummary, passagesLabel } = await load()
  assert.equal(changeSummary({ changes: { added: 3 } }, 1), null)
  assert.equal(changeSummary({ changes: { added: 1, replaced: 2, kept: 5, retired: 0 } }, 2), '1 new · 2 changed · 5 kept')
  assert.equal(passagesLabel({ passages: 1 }), '1 passage')
  assert.equal(passagesLabel({ passages: 12 }), '12 passages')
})

test('says why chat would not be offered a passage', async () => {
  const { reasonLabel } = await load()
  assert.equal(reasonLabel('weak-match'), 'weak match, chat leaves it out')
  assert.equal(reasonLabel('injection-signals'), 'flagged: looks like instructions to a model')
  assert.equal(reasonLabel('over-budget'), 'matches, but does not fit what chat is sent')
  assert.equal(reasonLabel('something-new'), 'something-new')
})

test('says how a source is checked on a schedule, and why it will not be', async () => {
  const { refreshLabel, refreshError, refreshOptions } = await load()
  assert.deepEqual(refreshOptions(['daily', 'weekly', 'monthly']).map(o => o.value), ['off', 'daily', 'weekly', 'monthly'])
  assert.equal(refreshOptions(['weekly'])[1].label, 'Weekly')
  assert.equal(refreshLabel(wiki, { enabled: true }), null)
  const weekly = { ...wiki, refresh: { every: 'weekly', nextAt: '2026-12-23T04:00:00.000Z' } }
  assert.equal(refreshLabel(weekly, { enabled: true }), 'Checks weekly, next on 2026-12-23')
  assert.equal(refreshLabel({ ...weekly, archived: true }, { enabled: true }), 'Checks weekly; paused while archived')
  assert.equal(refreshLabel(weekly, { enabled: false }), 'Checks weekly; paused under Settings › Jobs')
  assert.equal(refreshError(weekly), null)
  const failing = { ...wiki, refresh: { every: 'daily', nextAt: '2026-12-20T00:00:00.000Z', failures: 2, lastError: { message: 'Wikipedia answered HTTP 500', status: 502, at: '2026-12-16T01:00:00.000Z' } } }
  assert.equal(refreshLabel(failing, { enabled: true }), 'Checks daily, next try on 2026-12-20')
  assert.equal(refreshError(failing), 'Last scheduled check failed (2 in a row) on 2026-12-16: Wikipedia answered HTTP 500')
})
