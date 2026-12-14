// Settings › AI › Quality formatting: shares with their counts, too-few-ratings flags, failure kinds, bench scores
// and the bench answer grid.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/qualityFormat.js')

test('ratings show a share with counts and flag too few to compare', async () => {
  const { ratingSummary } = await load()
  assert.deepEqual(ratingSummary({}), { text: '—', title: 'No replies rated yet', few: true })
  const few = ratingSummary({ up: 2, down: 1 })
  assert.equal(few.text, '67% useful')
  assert.equal(few.few, true)
  assert.match(few.title, /2 useful, 1 missed of 3 rated \(too few to compare\)/)
  assert.equal(ratingSummary({ up: 4, down: 1 }).few, false)
})

test('failures name their kinds, most frequent first', async () => {
  const { failureSummary } = await load()
  assert.equal(failureSummary({}).text, '—')
  const s = failureSummary({ calls: 10, failures: 3, failureKinds: { timeout: 1, refusal: 2 } })
  assert.equal(s.text, '30%')
  assert.equal(s.title, '3 of 10 calls failed: refusal ×2, timeout ×1')
  assert.equal(failureSummary({ calls: 4 }).title, 'None of 4 calls failed')
})

test('re-asked replies are a share of chat replies', async () => {
  const { reaskedSummary } = await load()
  assert.equal(reaskedSummary({ reasked: 2, chatReplies: 8 }).text, '2 (25%)')
  assert.equal(reaskedSummary({ reasked: 0, chatReplies: 8 }).text, '0')
  assert.equal(reaskedSummary({ reasked: 1, chatReplies: 0 }).text, '1')
})

test('bench scores say who judged and how many were scored', async () => {
  const { benchSummary } = await load()
  assert.equal(benchSummary(null).text, '—')
  assert.equal(benchSummary({ meanScore: null, answered: 8, failed: 0 }).text, 'unscored')
  const s = benchSummary({ meanScore: 3.75, scored: 7, prompts: 8, failed: 1, judge: 'local' })
  assert.equal(s.text, '3.8 / 5')
  assert.equal(s.title, '7 of 8 prompts scored (judged by local); 1 failed')
  assert.equal(benchSummary({ meanScore: 4, scored: 8, prompts: 8, failed: 0, selfJudged: true }).selfJudged, true)
})

test('the bench grid has a row per prompt and a cell per candidate', async () => {
  const { benchGrid } = await load()
  const run = {
    candidates: [{ preset: 'a' }, { preset: 'b' }],
    results: [
      { candidate: 0, promptId: 'p1', ok: true },
      { candidate: 1, promptId: 'p1', ok: false },
      { candidate: 0, promptId: 'p2', ok: true },
    ],
  }
  const grid = benchGrid(run)
  assert.deepEqual(grid.map(r => r.promptId), ['p1', 'p2'])
  assert.equal(grid[1].cells[1], null, 'not answered yet')
  assert.equal(grid[0].cells[1].ok, false)
})
