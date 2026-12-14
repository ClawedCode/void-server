/**
 * Memory recall tuning (data/memories/retrieval.json): how search follows the graph, how recency weighs on a
 * memory's score, how much of the prompt recalled memories may use, and whether chat asks the model to cite them.
 * Read on every recall (a small file), so a change applies to the next message without a restart.
 *
 *   graph      enabled, hops (1-2), seeds (1-20), weight (0-2): the top `seeds` search results are followed
 *              `hops` steps along RELATES_TO and CITES; neighbours form a third ranked list in the fusion,
 *              counted `weight` times a vector or text rank (memory-search.js)
 *   recency    enabled, halfLifeDays (1-36500), weight (0-1): the score lost to age, shielded by importance
 *              (memory-scoring.js)
 *   context    budgetTokens (100-16000), maxMemories (1-50), minRelativeScore (0-1): the chat's memory budget,
 *              a count cap, and the share of the best memory's score a memory needs to be sent
 *   citations  enabled: label the memories in the prompt and ask the model to cite them (memory-citations.js)
 *
 * A missing or out-of-range stored value reads as its default; an update with one is refused.
 */

const { dataPath } = require('../utils/data-dir')
const { readJsonSync, writeJsonAtomicSync } = require('../lib/atomic-json')

const settingsPath = () => dataPath('memories', 'retrieval.json')

const DEFAULTS = Object.freeze({
  graph: Object.freeze({ enabled: true, hops: 1, seeds: 5, weight: 0.5 }),
  recency: Object.freeze({ enabled: true, halfLifeDays: 180, weight: 0.3 }),
  context: Object.freeze({ budgetTokens: 1200, maxMemories: 12, minRelativeScore: 0.4 }),
  citations: Object.freeze({ enabled: true })
})

// [kind, min, max] per numeric field; booleans are 'bool'
const FIELDS = {
  graph: { enabled: 'bool', hops: ['int', 1, 2], seeds: ['int', 1, 20], weight: ['num', 0, 2] },
  recency: { enabled: 'bool', halfLifeDays: ['int', 1, 36500], weight: ['num', 0, 1] },
  context: { budgetTokens: ['int', 100, 16000], maxMemories: ['int', 1, 50], minRelativeScore: ['num', 0, 1] },
  citations: { enabled: 'bool' }
}

const fieldProblem = (group, key, value) => {
  const rule = FIELDS[group][key]
  if (rule === 'bool') return typeof value === 'boolean' ? null : `${group}.${key} must be true or false`
  const [kind, min, max] = rule
  const ok = typeof value === 'number' && Number.isFinite(value) && (kind === 'num' || Number.isInteger(value)) &&
    value >= min && value <= max
  return ok ? null : `${group}.${key} must be ${kind === 'int' ? 'a whole number' : 'a number'} from ${min} to ${max}`
}

function getRetrievalSettings() {
  const stored = readJsonSync(settingsPath(), {}) || {}
  const out = {}
  for (const [group, fields] of Object.entries(FIELDS)) {
    out[group] = {}
    for (const key of Object.keys(fields)) {
      const value = stored[group]?.[key]
      out[group][key] = value !== undefined && !fieldProblem(group, key, value) ? value : DEFAULTS[group][key]
    }
  }
  return out
}

// The first problem with a patch, or null. Unknown groups and fields are refused so a typo is not silently ignored.
function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'settings must be an object'
  for (const [group, values] of Object.entries(patch)) {
    if (!Object.hasOwn(FIELDS, group)) return `unknown settings group "${String(group).slice(0, 40)}"`
    if (!values || typeof values !== 'object' || Array.isArray(values)) return `${group} must be an object`
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(FIELDS[group], key)) return `unknown setting "${group}.${String(key).slice(0, 40)}"`
      const problem = fieldProblem(group, key, value)
      if (problem) return problem
    }
  }
  return null
}

function updateRetrievalSettings(patch) {
  const error = validatePatch(patch)
  if (error) return { success: false, error }
  const current = getRetrievalSettings()
  const settings = Object.fromEntries(Object.keys(FIELDS).map(group => [group, { ...current[group], ...patch[group] }]))
  writeJsonAtomicSync(settingsPath(), settings)
  console.log(`✏️ Memory recall settings: graph ${settings.graph.enabled ? `${settings.graph.hops} hop(s)` : 'off'}, recency ${settings.recency.enabled ? `half-life ${settings.recency.halfLifeDays}d` : 'off'}, budget ${settings.context.budgetTokens} tokens, citations ${settings.citations.enabled ? 'on' : 'off'}`)
  return { success: true, settings }
}

module.exports = { DEFAULTS, getRetrievalSettings, updateRetrievalSettings }
