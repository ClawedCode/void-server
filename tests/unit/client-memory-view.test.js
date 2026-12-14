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

test('reembedSummary describes each re-embed job state in one line', async () => {
  const { reembedSummary } = await load()
  const job = (over) => ({ status: 'running', total: 10, processed: 4, updated: 3, skipped: 1, error: null, ...over })
  assert.equal(reembedSummary(null), '')
  assert.equal(reembedSummary({ status: 'idle' }), '')
  assert.match(reembedSummary(job({ total: null })), /Counting/)
  assert.equal(reembedSummary(job()), '4 of 10 memories · 3 re-embedded, 1 skipped')
  assert.equal(reembedSummary(job({ status: 'done', skipped: 0 })), 'Finished: 3 re-embedded')
  assert.match(reembedSummary(job({ status: 'cancelled' })), /^Cancelled after 3 re-embedded, 1 skipped\. Start again/)
  assert.equal(reembedSummary(job({ status: 'failed', error: 'model gone' })), 'Failed after 3 re-embedded, 1 skipped: model gone')
})

test('provenanceBadges adds a graph badge that says where the link came from', async () => {
  const { provenanceBadges } = await load()
  const badges = provenanceBadges({
    sources: ['graph'], vectorRank: null, textRank: null, graphRank: 1, graphScore: 0.4213,
    graphVia: { id: 'mem_a', hops: 2, relations: ['RELATES_TO', 'CITES'] }, fusedScore: 0.008
  })
  assert.equal(badges.length, 1)
  assert.equal(badges[0].label, 'graph #1 (0.42)')
  assert.equal(badges[0].title, 'Linked to mem_a by RELATES_TO → CITES (2 steps)')
  themeOnly(badges[0].className)
})

test('matchSummary names the graph as a signal', async () => {
  const { matchSummary } = await load()
  assert.equal(matchSummary({ matchSource: 'hybrid', provenance: { sources: ['vector', 'graph'] } }), 'vector + graph')
})

test('scoringSummary, selectionSummary and graphSummary explain a recall', async () => {
  const { scoringSummary, selectionSummary, graphSummary } = await load()
  assert.equal(scoringSummary({ match: 0.917, ageDays: 120.4, decay: 0.083 }), 'match 0.92 · 120d old · −8% decay')
  assert.equal(scoringSummary({ match: 1, ageDays: null, decay: 0 }), 'match 1.00')
  assert.equal(scoringSummary(null), '')

  const budget = selectionSummary({
    budgetTokens: 2400, baseTokens: 1200, borrowedTokens: 1200, usedTokens: 312,
    dropped: [{ id: 'a', reason: 'budget' }, { id: 'b', reason: 'weak' }, { id: 'c', reason: 'weak' }]
  })
  assert.equal(budget.label, '312 of 2400 tokens (1200 + 1200 from unused history)')
  assert.equal(budget.dropped, '1 over budget, 2 below the relevance floor')
  assert.equal(selectionSummary({ budgetTokens: 100, baseTokens: 100, borrowedTokens: 0, usedTokens: 0, dropped: [] }).label, '0 of 100 tokens')
  assert.equal(selectionSummary(null), null)

  assert.equal(graphSummary({ graph: { hops: 1, seeds: 5, neighbours: 3 }, weights: { graph: 0.5 } }), 'graph: 1 hop from 5 seeds, 3 linked (weight 0.5)')
  assert.equal(graphSummary({ graph: null }), null)
})

test('citationView lists cited memories first and counts them', async () => {
  const { citationView } = await import('../../client/src/components/chat/citations.js')
  const view = citationView([
    { ref: 'M1', cited: false, spans: [] },
    { ref: 'M2', cited: true, spans: [[0, 4], [9, 13]] },
    { ref: 'M3', cited: true, spans: [[5, 9]] }
  ])
  assert.equal(view.label, '3 memories in context · 2 cited')
  assert.deepEqual(view.items.map(c => [c.ref, c.status]), [['M2', 'cited 2×'], ['M3', 'cited'], ['M1', 'in context']])
  assert.equal(citationView([{ ref: 'M1', cited: false, spans: [] }]).label, '1 memory in context')
  assert.equal(citationView([]), null)
  assert.equal(citationView(undefined), null)
})

test('retrievalPatch sends only the changed fields, grouped', async () => {
  const { retrievalPatch } = await import('../../client/src/components/memories/retrievalPatch.js')
  const current = { graph: { enabled: true, hops: 1 }, citations: { enabled: true } }
  assert.deepEqual(retrievalPatch(current, { graph: { enabled: true, hops: 2 }, citations: { enabled: true } }), { graph: { hops: 2 } })
  assert.deepEqual(retrievalPatch(current, current), {})
  assert.deepEqual(retrievalPatch(null, current), {})
})

test('reembedSummary counts memories the model could not embed', async () => {
  const { reembedSummary } = await load()
  const done = { status: 'done', updated: 5, skipped: 0, failed: 2 }
  assert.equal(reembedSummary(done), 'Finished: 5 re-embedded, 2 the model could not embed')
})

test('reembedReasons says why each group of memories needs embedding', async () => {
  const { reembedReasons } = await load()
  assert.deepEqual(reembedReasons(null), [])
  assert.deepEqual(reembedReasons({
    model: 'embeddinggemma',
    byModel: [
      { model: 'nomic-embed-text', dimension: 768, count: 40 },
      { model: 'nomic-embed-text', dimension: 768, recorded: false, count: 9 },
      { model: null, dimension: null, count: 3 },
      { model: null, dimension: 384, count: 2 },
      { model: 'embeddinggemma', dimension: 512, count: 1 }
    ]
  }), [
    '40 embedded by nomic-embed-text (768-dim)',
    '9 embedded by nomic-embed-text (768-dim, from before models were recorded)',
    '3 with no embedding',
    '2 at 384 dimensions (model not recorded)',
    '1 at 512 dimensions'
  ])
})
