/**
 * Recall scoring and context sizing. Pure: no services, so tests and every recall path share it.
 *
 * Score. Each recalled memory has a match score in [0, 1] from how it was found (a hybrid search hit by its
 * fused rank; a memory about the user, in the same category, or recent and important at a fixed level). Age
 * then takes part of it away:
 *
 *   recency = 0.5 ^ (ageDays / halfLifeDays)                    1 today, 0.5 one half-life ago
 *   decay   = weight * (1 - recency) * (1 - importance)         the share of the match lost to age
 *   score   = match * (1 - decay)
 *
 * Importance shields a memory from decay: a memory of importance 1 never fades, one of importance 0 loses up
 * to `weight` of its match. Old memories are never dropped for being old, only outranked by fresher ones of the
 * same match and importance. A memory without a readable timestamp does not decay.
 *
 * Context sizing. A chat's memories are chosen to fit a token budget rather than a fixed count: best score
 * first, each line costed by the caller (estimateTokens of its prompt line), until the budget, the count cap, or the relevance floor (a share
 * of the best score) stops it. A line that does not fit is skipped and a shorter one below it may still go in.
 * The budget grows when the chat history is short: half of the history budget's unused room, at most the base
 * budget again, is lent to memories (planContextBudget).
 */


const DAY_MS = 24 * 60 * 60 * 1000

// Milliseconds since the epoch for an ISO string, a Date or a Neo4j DateTime; null when unreadable.
function timeOf(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value === 'object' && typeof value.toStandardDate === 'function') {
    const ms = value.toStandardDate().getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(String(value))
  return Number.isFinite(ms) ? ms : null
}

const round = (n, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits
const clamp01 = (n) => Math.min(1, Math.max(0, n))

/**
 * @param {{importance?: number, timestamp?: any}} memory
 * @param {number} match - how well it matched, 0..1
 * @param {{enabled: boolean, halfLifeDays: number, weight: number}} recency
 * @param {number} now - ms since the epoch
 * @returns {{score: number, match: number, importance: number, ageDays: number|null, recency: number|null, decay: number}}
 */
function scoreMemory(memory, match, recency, now) {
  const importance = clamp01(typeof memory.importance === 'number' ? memory.importance : 0.5)
  const at = timeOf(memory.timestamp)
  const ageDays = at === null ? null : Math.max(0, (now - at) / DAY_MS)
  const fresh = ageDays === null ? null : 0.5 ** (ageDays / recency.halfLifeDays)
  const decay = recency.enabled && fresh !== null ? recency.weight * (1 - fresh) * (1 - importance) : 0
  return {
    score: round(clamp01(match) * (1 - decay)),
    match: round(clamp01(match)),
    importance,
    ageDays: ageDays === null ? null : round(ageDays, 1),
    recency: fresh === null ? null : round(fresh),
    decay: round(decay)
  }
}

/**
 * The token budget for a chat's memories: the base, plus half of the history budget the history leaves unused,
 * at most the base again. Without a history budget (folding off) the base alone.
 */
function planContextBudget({ baseTokens, historyTokens = null, historyBudgetTokens = null }) {
  const spare = historyBudgetTokens && historyTokens !== null ? Math.max(0, historyBudgetTokens - historyTokens) : 0
  const borrowedTokens = Math.min(baseTokens, Math.floor(spare / 2))
  return { budgetTokens: baseTokens + borrowedTokens, baseTokens, borrowedTokens }
}

/**
 * Choose memories (ranked best first, each with relevanceScore) for the prompt.
 * @param {Array} ranked
 * @param {{budgetTokens: number, maxMemories: number, minRelativeScore: number, cost: Function}} options
 *   cost(memory) is the memory's estimated tokens in the prompt
 * @returns {{selected: Array, dropped: Array<{id: string, reason: 'budget'|'limit'|'weak', tokens: number}>, usedTokens: number}}
 *   each selected memory gains `tokens`
 */
function selectForContext(ranked, { budgetTokens, maxMemories, minRelativeScore, cost }) {
  const selected = []
  const dropped = []
  let usedTokens = 0
  const floor = (ranked[0]?.relevanceScore || 0) * minRelativeScore
  for (const memory of ranked) {
    const tokens = cost(memory)
    let reason = null
    if (memory.relevanceScore < floor) reason = 'weak'
    else if (selected.length >= maxMemories) reason = 'limit'
    else if (usedTokens + tokens > budgetTokens) reason = 'budget'
    if (reason) {
      dropped.push({ id: memory.id, reason, tokens })
      continue
    }
    selected.push({ ...memory, tokens })
    usedTokens += tokens
  }
  return { selected, dropped, usedTokens }
}

module.exports = { timeOf, scoreMemory, planContextBudget, selectForContext }
