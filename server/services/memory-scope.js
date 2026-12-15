/**
 * Memory scopes
 *
 * Every memory has one scope:
 * - `shared` (the default, and what a memory saved before scopes existed counts as): recalled everywhere
 * - `space:<id>`: a space is a label a chat can be assigned (chat settings). Memories written in that chat
 *   default to its space, and only that chat (or a caller naming the space) recalls them
 * - `person:<id>`: an id for someone a plugin or a federation peer identifies (for example a peer's server
 *   id). Only callers that name the person recall them
 * - `plugin:<short-name>`: memories a plugin wrote into its own scope through the `memoryScope` capability (for
 *   example `plugin:knowledge`). Chat never recalls them on its own; the plugin offers them as chat context, and
 *   other callers recall them only by naming the scope
 * - `canon:<cid>`: a record a subscribed canon lists (ADR 0028), the id being the canon's genesis CID. Chat recalls
 *   the scopes of the canons the owner subscribes to; unsubscribing leaves the memories where they are, out of recall
 *
 * Recall rule: a recall returns `shared` memories plus memories whose scope is in the call's active scopes.
 * Active scopes come from the chat (its space) or are passed explicitly (MCP tools, plugins, the search API).
 * Nothing else is ever active, so a caller that names no scope sees shared memories only.
 *
 * Scopes keep recall contexts apart; they are not an access-control boundary between callers the owner has
 * already authorised. Scoped memories never leave the server: federation exports, IPFS pins and marketplace
 * listings include shared memories only.
 */

const { HttpError } = require('../lib/http-error')

const SHARED = 'shared'
const MAX_ACTIVE_SCOPES = 16
const ID = '[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}'
const SPACE_ID = new RegExp(`^${ID}$`)
const NAMED_SCOPE = new RegExp(`^(space|person|plugin):${ID}$`)
// A canon is named by its genesis CID (CIDv1 raw sha2-256 base32, as canon-format checks)
const CANON_SCOPE = /^canon:bafkrei[a-z2-7]{52}$/
const CANON_PREFIX = 'canon:'
const SCOPE_RULE = '"shared", "space:<id>", "person:<id>", "plugin:<name>" or "canon:<cid>"'
const CYPHER_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/

const bad = (message) => new HttpError(400, message)

const isScope = (value) => value === SHARED || (typeof value === 'string' && (NAMED_SCOPE.test(value) || CANON_SCOPE.test(value)))
const isCanonScope = (value) => typeof value === 'string' && CANON_SCOPE.test(value)
const isSpaceId = (value) => typeof value === 'string' && SPACE_ID.test(value)

// A memory's scope: formatted memories and raw Neo4j nodes alike. Missing means shared.
const scopeOf = (memory) => {
  const value = (memory?.properties || memory)?.scope
  return value === undefined || value === null ? SHARED : String(value)
}

const describe = (value) => JSON.stringify(String(value).slice(0, 80))

// One scope for a write; undefined means shared.
const parseScope = (value) => {
  if (value === undefined) return SHARED
  if (!isScope(value)) throw bad(`scope ${describe(value)} must be ${SCOPE_RULE}`)
  return value
}

// The active scopes of a recall: shared first, then each named scope once.
const activeScopes = (scopes = []) => {
  if (!Array.isArray(scopes)) throw bad('scopes must be a list of scope names')
  const invalid = scopes.find(s => !isScope(s))
  if (invalid !== undefined) throw bad(`scope ${describe(invalid)} must be ${SCOPE_RULE}`)
  const named = [...new Set(scopes.filter(s => s !== SHARED))]
  if (named.length > MAX_ACTIVE_SCOPES) throw bad(`a recall may name at most ${MAX_ACTIVE_SCOPES} scopes`)
  return [SHARED, ...named]
}

// The scopes of a recall limited to the named scopes, without shared (a plugin searching only its own scope).
const onlyScopes = (scopes) => {
  if (!Array.isArray(scopes) || scopes.length === 0) throw bad('scopes must name at least one scope')
  return activeScopes(scopes).filter(s => scopes.includes(s))
}

// Query-string or JSON input: "space:a,person:b" or ["space:a"].
const parseScopeList = (raw) => {
  if (raw === undefined || raw === '') return activeScopes()
  if (typeof raw === 'string') return activeScopes(raw.split(',').map(s => s.trim()).filter(Boolean))
  return activeScopes(raw)
}

const isVisible = (memory, active = [SHARED]) => active.includes(scopeOf(memory))

const checkVariable = (variable) => {
  if (!CYPHER_VARIABLE.test(variable)) throw new Error(`Not a Cypher variable: ${variable}`)
  return variable
}

// Cypher predicate for recall queries; the query passes the active scopes as $scopes.
const scopeFilter = (variable) => `coalesce(${checkVariable(variable)}.scope, '${SHARED}') IN $scopes`

// Cypher predicate for anything that leaves the server (federation, IPFS, marketplace).
const SHARED_ONLY = (variable) => `coalesce(${checkVariable(variable)}.scope, '${SHARED}') = '${SHARED}'`

const isShared = (memory) => scopeOf(memory) === SHARED

// The scope a plugin writes into through the memoryScope capability: plugin:<short name>
const pluginScope = (pluginName) => {
  const scope = `plugin:${String(pluginName).replace(/^void-plugin-/, '')}`
  if (!isScope(scope)) throw new Error(`No memory scope for plugin ${describe(pluginName)}`)
  return scope
}

const chatWriteScope = (chat) => (isSpaceId(chat?.space) ? `space:${chat.space}` : SHARED)
const chatScopes = (chat) => activeScopes(isSpaceId(chat?.space) ? [`space:${chat.space}`] : [])

module.exports = {
  SHARED,
  CANON_PREFIX,
  isCanonScope,
  MAX_ACTIVE_SCOPES,
  SCOPE_RULE,
  isScope,
  pluginScope,
  isSpaceId,
  isShared,
  scopeOf,
  parseScope,
  activeScopes,
  onlyScopes,
  parseScopeList,
  isVisible,
  scopeFilter,
  SHARED_ONLY,
  chatScopes,
  chatWriteScope
}
