// Recall scoring (recency decay shielded by importance) and context sizing (token budget, count cap, relevance floor).
const test = require('node:test')
const assert = require('node:assert/strict')
const neo4j = require('neo4j-driver')

const { timeOf, scoreMemory, planContextBudget, selectForContext } = require('../../server/services/memory-scoring')

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString()
const RECENCY = { enabled: true, halfLifeDays: 100, weight: 0.4 }

test('timeOf reads ISO strings, Dates and Neo4j DateTimes; unreadable values are null', () => {
  assert.equal(timeOf('2026-12-01T00:00:00Z'), NOW)
  assert.equal(timeOf(new Date(NOW)), NOW)
  assert.equal(timeOf(new neo4j.types.DateTime(2026, 12, 1, 0, 0, 0, 0, 0)), NOW)
  for (const bad of [null, undefined, '', 'not a date', new Date('x')]) assert.equal(timeOf(bad), null)
})

test('recency halves every half-life and decay takes weight * (1 - recency) * (1 - importance)', () => {
  const fresh = scoreMemory({ importance: 0, timestamp: daysAgo(0) }, 0.9, RECENCY, NOW)
  assert.equal(fresh.recency, 1)
  assert.equal(fresh.decay, 0)
  assert.equal(fresh.score, 0.9)

  const old = scoreMemory({ importance: 0, timestamp: daysAgo(100) }, 0.9, RECENCY, NOW)
  assert.equal(old.ageDays, 100)
  assert.equal(old.recency, 0.5)
  assert.equal(old.decay, 0.2) // 0.4 * 0.5 * 1
  assert.equal(old.score, 0.72)
})

test('importance shields a memory from decay: importance 1 never fades', () => {
  const at = daysAgo(1000)
  const important = scoreMemory({ importance: 1, timestamp: at }, 0.8, RECENCY, NOW)
  const middling = scoreMemory({ importance: 0.5, timestamp: at }, 0.8, RECENCY, NOW)
  const trivial = scoreMemory({ importance: 0, timestamp: at }, 0.8, RECENCY, NOW)
  assert.equal(important.score, 0.8)
  assert.ok(middling.score < important.score && trivial.score < middling.score)
  assert.ok(trivial.score >= 0.8 * (1 - RECENCY.weight), 'never loses more than weight of its match')
})

test('no decay without a timestamp or with recency off; missing importance counts as 0.5', () => {
  const undated = scoreMemory({ importance: 0 }, 0.7, RECENCY, NOW)
  assert.deepEqual(undated, { score: 0.7, match: 0.7, importance: 0, ageDays: null, recency: null, decay: 0 })
  const off = scoreMemory({ importance: 0, timestamp: daysAgo(500) }, 0.7, { ...RECENCY, enabled: false }, NOW)
  assert.equal(off.score, 0.7)
  assert.ok(off.recency < 0.1, 'recency still reported for the debug view')
  assert.equal(scoreMemory({ timestamp: daysAgo(100) }, 1, RECENCY, NOW).importance, 0.5)
})

test('a fresher memory outranks an older one of the same match and importance', () => {
  const newer = scoreMemory({ importance: 0.4, timestamp: daysAgo(10) }, 0.8, RECENCY, NOW)
  const older = scoreMemory({ importance: 0.4, timestamp: daysAgo(400) }, 0.8, RECENCY, NOW)
  assert.ok(newer.score > older.score)
})

test('planContextBudget lends half the unused history budget, at most the base again', () => {
  assert.deepEqual(planContextBudget({ baseTokens: 1000 }), { budgetTokens: 1000, baseTokens: 1000, borrowedTokens: 0 })
  assert.deepEqual(planContextBudget({ baseTokens: 1000, historyTokens: 7000, historyBudgetTokens: 8000 }), { budgetTokens: 1500, baseTokens: 1000, borrowedTokens: 500 })
  assert.deepEqual(planContextBudget({ baseTokens: 1000, historyTokens: 0, historyBudgetTokens: 8000 }), { budgetTokens: 2000, baseTokens: 1000, borrowedTokens: 1000 })
  assert.equal(planContextBudget({ baseTokens: 1000, historyTokens: 9000, historyBudgetTokens: 8000 }).borrowedTokens, 0)
  assert.equal(planContextBudget({ baseTokens: 1000, historyTokens: 0, historyBudgetTokens: null }).borrowedTokens, 0, 'folding off: no history budget to borrow from')
})

const ranked = (...entries) => entries.map(([id, relevanceScore, tokens]) => ({ id, relevanceScore, tokens }))
const cost = (m) => m.tokens

test('selectForContext fills the budget best first and skips a line that does not fit', () => {
  const { selected, dropped, usedTokens } = selectForContext(
    ranked(['a', 0.9, 40], ['b', 0.8, 70], ['c', 0.7, 50]),
    { budgetTokens: 100, maxMemories: 10, minRelativeScore: 0, cost }
  )
  assert.deepEqual(selected.map(m => m.id), ['a', 'c'], 'b does not fit; the shorter c below it does')
  assert.deepEqual(dropped, [{ id: 'b', reason: 'budget', tokens: 70 }])
  assert.equal(usedTokens, 90)
  assert.equal(selected[0].tokens, 40)
})

test('selectForContext stops at the count cap and drops memories under the relevance floor', () => {
  const memories = ranked(['a', 1, 1], ['b', 0.9, 1], ['c', 0.8, 1], ['weak', 0.3, 1])
  const capped = selectForContext(memories, { budgetTokens: 1000, maxMemories: 2, minRelativeScore: 0.5, cost })
  assert.deepEqual(capped.selected.map(m => m.id), ['a', 'b'])
  assert.deepEqual(capped.dropped.map(d => [d.id, d.reason]), [['c', 'limit'], ['weak', 'weak']])
  assert.deepEqual(selectForContext([], { budgetTokens: 10, maxMemories: 2, minRelativeScore: 0.5 }), { selected: [], dropped: [], usedTokens: 0 })
})
