// client/src/components/memories/memoryView.js: pure helpers behind the chat DebugPanel recall view
// and the Memories Hygiene tab.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/memoryView.js')

const themeOnly = (cls) => assert.doesNotMatch(cls, /#|rgb|-(red|green|yellow|amber|blue|purple)-\d/, 'theme classes only')

test('provenanceBadges shows each list a memory matched in with rank and score', async () => {
  const { provenanceBadges } = await load()
  const badges = provenanceBadges({ sources: ['vector', 'fulltext'], vectorRank: 2, vectorScore: 0.8312, textRank: 1, textScore: 4.2, fusedScore: 0.0325 })
  assert.deepEqual(badges.map(b => b.label), ['vector #2 (0.83)', 'text #1 (4.20)'])
  badges.forEach(b => themeOnly(b.className))
  assert.deepEqual(provenanceBadges(null), [])
})

test('matchSummary says why a memory was recalled', async () => {
  const { matchSummary } = await load()
  assert.equal(matchSummary({ matchSource: 'hybrid', provenance: { sources: ['vector', 'fulltext'] } }), 'vector + text')
  assert.equal(matchSummary({ matchSource: 'hybrid', provenance: { sources: ['fulltext'] } }), 'text')
  assert.equal(matchSummary({ matchSource: 'hybrid', provenance: { sources: ['vector'] } }), 'vector')
  assert.equal(matchSummary({ matchSource: 'user', provenance: null }), 'about this user')
  assert.equal(matchSummary({ matchSource: 'recent', provenance: null }), 'recent, important')
  assert.equal(matchSummary({ matchSource: 'category', provenance: null }), 'same category')
  assert.equal(matchSummary({}), 'unknown')
})

test('searchModeView flags degraded searches and explains the notes', async () => {
  const { searchModeView } = await load()
  const ok = searchModeView({ mode: 'hybrid', notes: [], k: 60 })
  assert.equal(ok.degraded, false)
  assert.equal(ok.label, 'Hybrid (vector + text), RRF k=60')
  themeOnly(ok.className)

  const down = searchModeView({ mode: 'fulltext-only', notes: ['embedding-unavailable'], k: 60 })
  assert.equal(down.degraded, true)
  assert.match(down.notes[0], /embedding model/i)
  themeOnly(down.className)

  const mismatch = searchModeView({ mode: 'fulltext-only', notes: ['vector-dimension-mismatch'], k: 60 })
  assert.match(mismatch.notes[0], /dimension/i)

  assert.equal(searchModeView({ mode: 'x', notes: ['something-new'], k: 1 }).notes[0], 'something-new')
  assert.equal(searchModeView(null), null)
})

test('hygiene helpers label duplicate reasons and similarity', async () => {
  const { reasonLabel, formatSimilarity } = await load()
  assert.equal(reasonLabel(['text', 'vector']), 'same text + similar meaning')
  assert.equal(reasonLabel(['vector']), 'similar meaning')
  assert.equal(reasonLabel(['text']), 'same text')
  assert.equal(formatSimilarity(0.9712), '97.1%')
  assert.equal(formatSimilarity(1), '100%')
})

test('previewText trims memory text for list rows', async () => {
  const { previewText } = await load()
  assert.equal(previewText('short'), 'short')
  assert.equal(previewText('x'.repeat(300), 10), `${'x'.repeat(10)}…`)
  assert.equal(previewText({ text: 'nested' }), 'nested')
  assert.equal(previewText(null), '')
})

test('searchModeView explains a partial vector search after a model change', async () => {
  const { searchModeView } = await load()
  const view = searchModeView({ mode: 'hybrid', notes: ['reembed-needed'], k: 60 })
  assert.equal(view.degraded, true)
  assert.match(view.notes[0], /re-embed/i)
})
