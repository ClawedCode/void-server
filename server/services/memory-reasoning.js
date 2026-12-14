/**
 * Graph reasoning with the local model (ADR 0021)
 *
 * Reads memories next to their nearest neighbours and proposes, for the owner's review (memory-graph-review.js):
 * - how a memory relates to each neighbour: it supersedes it (the later one replaces the earlier), contradicts it,
 *   supports it or elaborates on it
 * - the named entities it mentions that no entity covers yet
 *
 * Only a model on this machine or the LAN is asked: a preset whose backend is local (Ollama or Splash) and whose
 * endpoint is a loopback or private address, never a cloud API, and never a fallback (the call chain runs with
 * fallback: false). Without one the analysis is unavailable and says why; the rest of the graph (entity matching,
 * links, timelines) works without a model.
 *
 * Two ways in:
 * - Analyze: a memory is queued, one model call each, one at a time. Memories saved from chat (approved model
 *   proposals, or saved straight away with auto-approve on) are queued automatically while `analyzeChat` is on;
 *   the owner can queue any memory
 * - Scan for contradictions: a job over the graph. Pairs of memories that are close in meaning but not duplicates
 *   (cosine 0.7 to 0.95, from the vector index), not linked or decided before, are judged in groups by their
 *   first memory; only supersessions and contradictions are proposed. Progress goes to the owner as
 *   `memory:reasoning`; one run at a time; cancel stops after the current group
 *
 * The memory texts are untrusted data in the prompt (input-sanitizer.wrapUntrusted). The model's reply is parsed
 * strictly: unknown labels, kinds and relations are dropped, and an entity is proposed only when its name appears
 * in the memory's text. Settings live in data/memories/reasoning.json.
 */

const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { readJsonSync, writeJsonAtomicSync } = require('../lib/atomic-json')
const { wrapUntrusted } = require('../lib/input-sanitizer')
const { isPrivateHost } = require('../utils/endpoint-validation')
const { parseJsonFromModel } = require('../lib/fenced-json')
const { dataPath } = require('../utils/data-dir')
const { activeScopes, scopeOf } = require('./memory-scope')
const { notWithdrawnImport, isUntrustedSource } = require('./memory-record-state')
const { VECTOR_INDEX_NAME, sameModel, modelParams, vectorCandidates } = require('./memory-indexes')
const { ENTITY_KINDS, normalizeKey, findMentions } = require('./memory-entities')
const { pairHash } = require('./memory-graph-review')

const TIERS = ['light', 'medium', 'deep']
const DEFAULT_SETTINGS = Object.freeze({ analyzeChat: true, preset: null, tier: 'light' })
const RELATIONS = ['supersedes', 'contradicts', 'supports', 'elaborates', 'unrelated']
const MAX_CANDIDATES = 5
const SEARCH_CANDIDATES = 10
const MAX_TEXT = 600
const MAX_REASON = 300
const MAX_ENTITIES = 8
const MAX_QUEUE = 100
const DEFAULT_SCAN_PAIRS = 40
const MAX_SCAN_PAIRS = 200
// Cosine band for a scan: closer than this is a duplicate (Hygiene), further is likely unrelated
const SCAN_MIN_COSINE = 0.7
const SCAN_MAX_COSINE = 0.95
const SCAN_NEIGHBOURS = 10
const EVENT = 'memory:reasoning'
const PRESET_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

const bad = (message) => new HttpError(400, message)
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const dayOf = (timestamp) => (typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}/.test(timestamp) ? timestamp.slice(0, 10) : 'unknown date')
const timeOf = (timestamp) => {
  const t = Date.parse(timestamp)
  return Number.isFinite(t) ? t : 0
}
// When this server learned a memory: its timestamp for the owner's own; for one from a peer, the marketplace or a
// record, when it was received here (its own timestamp is whatever the sender wrote, 2099 included). An import
// written before receivedAt was recorded has no known date, so it never counts as the newer of two memories.
const learnedAt = (m) => (isUntrustedSource(m.source) ? m.receivedAt || null : m.timestamp)
// Skipped, not failed: chat analysis while no local model is set up
const SKIPPED = Symbol('skipped')

// ---------- settings ----------

const settingsPath = () => dataPath('memories', 'reasoning.json')

function getReasoningSettings(file = settingsPath()) {
  const stored = readJsonSync(file, {}) || {}
  return {
    analyzeChat: typeof stored.analyzeChat === 'boolean' ? stored.analyzeChat : DEFAULT_SETTINGS.analyzeChat,
    preset: typeof stored.preset === 'string' && PRESET_ID.test(stored.preset) ? stored.preset : null,
    tier: TIERS.includes(stored.tier) ? stored.tier : DEFAULT_SETTINGS.tier
  }
}

function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('settings must be an object')
  const unknown = Object.keys(patch).filter(k => !Object.hasOwn(DEFAULT_SETTINGS, k))
  if (unknown.length) throw bad(`unknown setting ${unknown.join(', ')}`)
  if (patch.analyzeChat !== undefined && typeof patch.analyzeChat !== 'boolean') throw bad('analyzeChat must be true or false')
  if (patch.preset !== undefined && patch.preset !== null && !(typeof patch.preset === 'string' && PRESET_ID.test(patch.preset))) {
    throw bad('preset must be a preset id or null (choose automatically)')
  }
  if (patch.tier !== undefined && !TIERS.includes(patch.tier)) throw bad(`tier must be one of ${TIERS.join(', ')}`)
  return patch
}

// ---------- which model ----------

/**
 * The local preset to reason with: the one chosen in the settings, else the chat preset when it is local, else
 * the first enabled local preset. Pure: takes the presets ({ id: preset }), the chat assignment and a
 * backend -> family lookup. -> { presetId, tier, label } or { reason }.
 */
// Local means on this machine or the LAN: a local backend (Ollama or Splash) at a loopback or private address. A
// local backend pointed at a public host is a remote model and is never used.
const isPrivateEndpoint = (endpoint) => typeof endpoint === 'string' && URL.canParse(endpoint) && isPrivateHost(new URL(endpoint).hostname)
const isLocalPreset = (preset, { familyOf, endpointOf }) =>
  Boolean(preset?.enabled) && familyOf(preset.backend) === 'local' && isPrivateEndpoint(endpointOf(preset))

function chooseLocalPreset({ presets, chatPreset, settings, familyOf, endpointOf }) {
  const isLocal = (id) => isLocalPreset(presets[id], { familyOf, endpointOf })
  const label = (id) => `${presets[id].name || id} (${settings.tier})`
  if (settings.preset) {
    if (!Object.hasOwn(presets, settings.preset)) return { reason: `The chosen preset "${settings.preset}" no longer exists` }
    if (!isLocal(settings.preset)) return { reason: `The chosen preset "${settings.preset}" is not an enabled local model (Ollama or Splash at a private address)` }
    return { presetId: settings.preset, tier: settings.tier, label: label(settings.preset) }
  }
  if (chatPreset && Object.hasOwn(presets, chatPreset) && isLocal(chatPreset)) {
    return { presetId: chatPreset, tier: settings.tier, label: label(chatPreset) }
  }
  const first = Object.keys(presets).sort().find(isLocal)
  if (first) return { presetId: first, tier: settings.tier, label: label(first) }
  return { reason: 'No local model is enabled: enable an Ollama or Splash preset on this machine or the LAN in Settings > AI' }
}

// The presets the settings may choose from: enabled local ones
function localPresetsOf({ presets, familyOf, endpointOf }) {
  return Object.entries(presets)
    .filter(([, p]) => isLocalPreset(p, { familyOf, endpointOf }))
    .map(([id, p]) => ({ id, name: p.name || id }))
}

// ---------- prompt and reply ----------

const memoryLine = (ref, m) => {
  const when = isUntrustedSource(m.source) ? `received ${dayOf(learnedAt(m))}, from someone else` : dayOf(m.timestamp)
  return `${ref} [${when}]: ${clip(String(m.content || '').replace(/\s+/g, ' ').trim(), MAX_TEXT)}`
}

/**
 * The prompt for one memory and its candidates (labelled C1, C2, ...). With `entities`, the model also lists the
 * named entities the memory mentions.
 */
function buildPrompt(focus, candidates, { entities = true } = {}) {
  const data = [memoryLine('A', focus), ...candidates.map((c, i) => memoryLine(`C${i + 1}`, c))].join('\n')
  const wrapped = wrapUntrusted(data, { label: 'memories' })
  const shape = entities
    ? '{"relations":[{"candidate":"C1","relation":"supersedes","reason":"one short sentence"}],"entities":[{"name":"Ada","kind":"person"}]}'
    : '{"relations":[{"candidate":"C1","relation":"contradicts","reason":"one short sentence"}]}'
  return [
    'You compare memories from one person\'s memory graph. Memory A is compared with each candidate memory (C1, C2, ...). Each memory shows the date it was recorded.',
    wrapped.instruction,
    wrapped.text,
    '',
    'For each candidate, choose how A and the candidate relate:',
    '- "supersedes": both are about the same thing and the later one (by date) updates or replaces what the earlier one says (a changed plan, preference or fact)',
    '- "contradicts": they disagree and it is not clear that one replaces the other',
    '- "supports": A gives evidence for what the candidate says',
    '- "elaborates": A adds detail about the same subject',
    '- "unrelated": none of these. Use it whenever you are unsure',
    ...(entities ? [`Also list the named entities memory A mentions by name (kinds: ${ENTITY_KINDS.join(', ')}). Use the name exactly as A writes it. Leave out common nouns, dates and numbers.`] : []),
    '',
    'Reply with JSON only, no other text, in this shape:',
    shape
  ].join('\n')
}

// The JSON object in a reply (models wrap it in prose or code fences), or null
const parseJsonObject = (text) => {
  const { ok, value } = parseJsonFromModel(text)
  return ok && value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

/**
 * A model reply -> { relations: [{ candidate: index, relation, reason }], entities: [{ name, kind }] }, keeping only
 * what is well formed: a known candidate label, a known relation other than unrelated (one per candidate, the first),
 * and an entity whose name appears in the focus memory's text.
 */
function parseJudgement(reply, { candidates, focusText, entities = true }) {
  const json = parseJsonObject(reply)
  if (!json) return null
  const seen = new Set()
  const relations = (Array.isArray(json.relations) ? json.relations : []).flatMap((r) => {
    const match = /^C(\d+)$/i.exec(String(r?.candidate ?? '').trim())
    const index = match ? Number(match[1]) - 1 : -1
    const relation = String(r?.relation ?? '').toLowerCase().trim()
    if (index < 0 || index >= candidates || seen.has(index) || !RELATIONS.includes(relation) || relation === 'unrelated') return []
    seen.add(index)
    return [{ candidate: index, relation, reason: typeof r.reason === 'string' ? clip(r.reason.trim(), MAX_REASON) : '' }]
  })
  const names = new Set()
  const found = !entities ? [] : (Array.isArray(json.entities) ? json.entities : []).flatMap((e) => {
    const name = typeof e?.name === 'string' ? e.name.replace(/\s+/g, ' ').trim() : ''
    const key = normalizeKey(name)
    if (name.length < 2 || name.length > 80 || names.has(key)) return []
    if (!findMentions(focusText, [{ id: 'x', keys: [key] }]).length) return []
    names.add(key)
    return [{ name, kind: ENTITY_KINDS.includes(e.kind) ? e.kind : 'thing' }]
  }).slice(0, MAX_ENTITIES)
  return { relations, entities: found }
}

/**
 * A judgement -> review proposals. Supersedes and contradicts become contradiction items (newer/older by date);
 * supports and elaborates become relation items from the focus memory (unless onlyContradictions).
 */
function toProposals(focus, candidates, judgement, { origin, model, onlyContradictions = false }) {
  const proposals = []
  for (const { candidate, relation, reason } of judgement.relations) {
    const other = candidates[candidate]
    if (relation === 'supersedes' || relation === 'contradicts') {
      const newer = timeOf(learnedAt(other)) > timeOf(learnedAt(focus)) ? other.id : focus.id
      proposals.push({ kind: 'contradiction', origin, model, reason, a: focus.id, b: other.id, suggestion: relation, newer })
    } else if (!onlyContradictions) {
      proposals.push({ kind: 'relation', origin, model, reason, from: focus.id, to: other.id, relation })
    }
  }
  for (const entity of judgement.entities) {
    proposals.push({ kind: 'entity', origin, model, reason: `Named in ${focus.id}`, entity, memoryIds: [focus.id] })
  }
  return proposals
}

// ---------- Cypher ----------

const LOAD = `
  MATCH (m:Memory) WHERE m.id IN $ids
  RETURN m.id AS id, m.content AS content, toString(m.timestamp) AS timestamp, toString(m.receivedAt) AS receivedAt,
         m.scope AS scope, m.source AS source,
         m.recordWithdrawnAt AS recordWithdrawnAt, m.recordKeptAt AS recordKeptAt`

const sameOrShared = `(coalesce(m.scope, 'shared') = coalesce(node.scope, 'shared') OR coalesce(m.scope, 'shared') = 'shared' OR coalesce(node.scope, 'shared') = 'shared')`

// Pairs close in meaning but not duplicates, with no supersession, contradiction or typed relation between them
const SCAN_PAIRS = `
  MATCH (m:Memory)
  WHERE m.embedding IS NOT NULL AND size(m.embedding) = $dimension AND ${notWithdrawnImport('m')} AND ${sameModel('m')}
  CALL db.index.vector.queryNodes($indexName, $neighbours, m.embedding) YIELD node, score
  WITH m, node, score
  WHERE node <> m AND m.id < node.id AND score >= $minScore AND score < $maxScore AND ${notWithdrawnImport('node')}
    AND ${sameModel('node')}
    AND ${sameOrShared}
    AND NOT EXISTS { MATCH (m)-[:SUPERSEDES|CONTRADICTS]-(node) }
    AND NOT EXISTS { MATCH (m)-[r:RELATES_TO]-(node) WHERE r.kind IS NOT NULL }
    AND NOT ('pair:' + m.id + '|' + node.id) IN $known AND NOT ('pair:' + node.id + '|' + m.id) IN $known
  RETURN m.id AS a, node.id AS b, score
  ORDER BY score DESC
  LIMIT $maxPairs`

// Neo4j reports cosine scores as (1 + cos) / 2
const cosineToScore = (cos) => (1 + cos) / 2

const idleScan = () => ({
  status: 'idle', total: 0, processed: 0, proposed: 0, failed: 0, startedAt: null, finishedAt: null, error: null
})

/**
 * @param {object} deps
 * @param {{read: Function, isAvailable: Function}} deps.db
 * @param {{search: Function}} deps.search hybrid search (memory-search.js)
 * @param {{propose: Function, remember: Function, knownHashes: Function}} deps.review
 * @param {{decidedWith: Function}} deps.links
 * @param {{findByName: Function}} deps.entities
 * @param {() => Promise<{presetId?: string, tier?: string, label?: string, reason?: string}>} deps.resolveModel
 * @param {(model: object, prompt: string) => Promise<{success: boolean, content?: string, error?: string}>} deps.generate
 * @param {() => {status: Function, ready: Function}} deps.indexes
 * @param {() => object} [deps.settings]
 */
function createMemoryReasoning({
  db, search, review, links, entities, resolveModel, generate, indexes,
  settings = getReasoningSettings, notify = () => {}, now = () => new Date(), log = console.log
}) {
  const queue = []
  const queued = new Set()
  let working = null
  const counters = { analyzed: 0, proposed: 0, failed: 0, skipped: 0, lastError: null }
  let scan = idleScan()
  let scanCancel = false
  let scanRun = null

  const load = async (ids) => new Map((await db.read(LOAD, { ids })).map(r => [r.id, r]))

  // Ask the model about a focus memory and its candidates -> proposals held for review
  const judge = async (model, focus, candidates, { origin, withEntities, onlyContradictions }) => {
    const prompt = buildPrompt(focus, candidates, { entities: withEntities })
    const reply = await generate(model, prompt)
    if (!reply?.success) throw new Error(reply?.error || 'the model did not answer')
    const judgement = parseJudgement(reply.content, { candidates: candidates.length, focusText: focus.content, entities: withEntities })
    if (!judgement) throw new Error('the model did not answer with JSON')
    // Entities already known (by name or alias) are linked by matching, not proposed
    const fresh = []
    for (const entity of judgement.entities) {
      if (!await entities.findByName(entity.name)) fresh.push(entity)
    }
    const proposals = toProposals(focus, candidates, { ...judgement, entities: fresh }, { origin, model: model.label, onlyContradictions })
    if (!proposals.length) return 0
    return (await review.propose(proposals)).held.length
  }

  // The nearest memories to a focus memory that may be compared with it: same scope or shared, not the memory
  // itself, no decided or pending pair
  const candidatesFor = async (focus) => {
    const scopes = activeScopes(scopeOf(focus) === 'shared' ? [] : [scopeOf(focus)])
    const found = await search.search(focus.content, { limit: SEARCH_CANDIDATES, scopes, withdrawn: false })
    const ids = found.results
      .filter(r => r.provenance.sources.some(s => s === 'vector' || s === 'fulltext'))
      .map(r => r.memory.properties.id)
      .filter(id => id && id !== focus.id)
    const known = await review.knownHashes()
    const decided = await links.decidedWith(focus.id, ids)
    const fresh = ids.filter(id => !decided.has(id) && !known.has(pairHash(focus.id, id))).slice(0, MAX_CANDIDATES)
    const rows = await load(fresh)
    return fresh.map(id => rows.get(id)).filter(Boolean)
  }

  const analyzeOne = async (memoryId, origin) => {
    const model = await resolveModel()
    if (!model.presetId && origin === 'chat') return SKIPPED
    if (!model.presetId) throw new HttpError(503, model.reason)
    const focus = (await load([memoryId])).get(memoryId)
    if (!focus) return 0
    // No text: nothing to compare and no entity to find, so no model call
    if (!String(focus.content || '').trim()) return 0
    const candidates = await candidatesFor(focus)
    const held = await judge(model, focus, candidates, { origin, withEntities: true, onlyContradictions: false })
    if (held) log(`🧩 Analyzed ${memoryId}: ${held} proposal(s) held for review`)
    return held
  }

  const drain = async () => {
    while (queue.length) {
      const { memoryId, origin } = queue.shift()
      queued.delete(memoryId)
      const held = await analyzeOne(memoryId, origin).catch((err) => {
        counters.failed++
        counters.lastError = err.message
        log(`⚠️ Memory analysis of ${memoryId} failed: ${err.message}`)
        return null
      })
      if (held === SKIPPED) counters.skipped++
      else if (held !== null) {
        counters.analyzed++
        counters.proposed += held
      }
    }
  }

  /**
   * Queue a memory for analysis. origin `chat` is skipped while analyzeChat is off. Never throws; the reason a
   * memory is not queued comes back as { queued: false, reason }.
   */
  const enqueue = (memoryId, origin = 'analyze') => {
    if (origin === 'chat' && !settings().analyzeChat) return { queued: false, reason: 'off' }
    if (queued.has(memoryId)) return { queued: true, position: queue.findIndex(q => q.memoryId === memoryId) + 1 }
    if (queue.length >= MAX_QUEUE) return { queued: false, reason: 'queue-full' }
    queue.push({ memoryId, origin })
    queued.add(memoryId)
    const position = queue.length
    if (!working) {
      working = drain().finally(() => { working = null })
    }
    return { queued: true, position }
  }

  /** Queue a memory the owner asked about: 503 without a local model, 404 for an unknown memory. */
  const analyze = async (memoryId) => {
    const model = await resolveModel()
    if (!model.presetId) throw new HttpError(503, model.reason)
    if (!(await load([memoryId])).has(memoryId)) throw new HttpError(404, `Memory ${memoryId} not found`)
    const result = enqueue(memoryId, 'analyze')
    if (!result.queued) throw new HttpError(429, 'The analysis queue is full: try again when it has run')
    return result
  }

  // ---------- scan ----------

  const publish = () => notify(EVENT, scan)

  const scanPairs = async (maxPairs) => {
    await indexes.ready()
    const status = indexes.status()
    if (!status.vectorDimension) {
      throw new HttpError(409, 'The scan needs the vector index: check the embedding model on the Hygiene tab and re-embed if asked')
    }
    const known = await review.knownHashes()
    const rows = await db.read(SCAN_PAIRS, {
      // Vectors of two embedding models are not comparable: only the current model's are paired
      ...modelParams({}, status),
      dimension: status.vectorDimension,
      indexName: VECTOR_INDEX_NAME,
      neighbours: neo4j.int(vectorCandidates(SCAN_NEIGHBOURS, status)),
      minScore: cosineToScore(SCAN_MIN_COSINE),
      maxScore: cosineToScore(SCAN_MAX_COSINE),
      // Pairs decided, judged or pending are left out before the LIMIT, so each run reaches new pairs
      known: [...known],
      maxPairs: neo4j.int(maxPairs)
    })
    return rows.filter(r => !known.has(pairHash(r.a, r.b))).slice(0, maxPairs)
  }

  const runScan = async (model, pairs) => {
    const groups = new Map()
    for (const { a, b } of pairs) {
      if (!groups.has(a)) groups.set(a, [])
      if (groups.get(a).length < MAX_CANDIDATES) groups.get(a).push(b)
    }
    scan.total = [...groups.values()].reduce((n, g) => n + g.length, 0)
    publish()
    for (const [a, others] of groups) {
      if (scanCancel) break
      const rows = await load([a, ...others])
      const focus = rows.get(a)
      const candidates = others.map(id => rows.get(id)).filter(Boolean)
      if (focus && candidates.length) {
        const held = await judge(model, focus, candidates, { origin: 'scan', withEntities: false, onlyContradictions: true })
          .then(async (n) => {
            // Judged pairs are not sent again, whatever the model made of them
            await review.remember(candidates.map(c => pairHash(focus.id, c.id)))
            return n
          })
          .catch((err) => {
            scan.failed += others.length
            scan.error = err.message
            return 0
          })
        scan.proposed += held
      }
      scan.processed += others.length
      publish()
    }
  }

  /** Start a scan over the graph (202 from the route). 409 while one runs; 503 without a local model. */
  const startScan = async ({ limit = DEFAULT_SCAN_PAIRS } = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SCAN_PAIRS) throw bad(`limit must be a whole number from 1 to ${MAX_SCAN_PAIRS}`)
    if (scanRun) throw new HttpError(409, 'A scan is already running')
    if (!await db.isAvailable()) throw new HttpError(503, 'Neo4j is not connected: the scan needs the graph database')
    const model = await resolveModel()
    if (!model.presetId) throw new HttpError(503, model.reason)
    const pairs = await scanPairs(limit)
    scanCancel = false
    scan = { ...idleScan(), status: 'running', startedAt: now().toISOString(), model: model.label }
    log(`🧩 Contradiction scan started: ${pairs.length} pair(s) with ${model.label}`)
    scanRun = runScan(model, pairs)
      .then(() => { scan.status = scanCancel ? 'cancelled' : 'done' })
      .catch((err) => {
        scan.status = 'failed'
        scan.error = err.message
      })
      .finally(() => {
        scan.finishedAt = now().toISOString()
        scanRun = null
        log(`🧩 Contradiction scan ${scan.status}: ${scan.processed}/${scan.total} pair(s), ${scan.proposed} proposal(s)`)
        publish()
      })
    return { ...scan }
  }

  const cancelScan = () => {
    if (scanRun) scanCancel = true
    return { ...scan, ...(scanRun && { cancelling: true }) }
  }

  const status = async () => {
    const model = await resolveModel()
    return {
      settings: settings(),
      model: model.presetId ? { available: true, presetId: model.presetId, tier: model.tier, label: model.label } : { available: false, reason: model.reason },
      queue: { pending: queue.length, running: Boolean(working), ...counters },
      scan: { ...scan }
    }
  }

  // Waits for queued analyses and a running scan (tests)
  const idle = async () => {
    while (working || scanRun) await (working || scanRun)
  }

  return { enqueue, analyze, startScan, cancelScan, status, idle }
}

// The live preset lookups: backend family and the endpoint a preset resolves to (materialize, as calls use it)
const presetLookups = () => {
  const { getConfig } = require('./ai/config-store')
  const { backendById } = require('./ai/backends')
  const { materialize } = require('./ai/materialize')
  const config = getConfig()
  return {
    presets: config.presets,
    familyOf: (backend) => backendById(backend)?.family,
    endpointOf: (preset) => materialize(preset, { runtimes: config.runtimes || {} }).resolved?.endpoint ?? null
  }
}

let instance = null

function getMemoryReasoning() {
  if (!instance) {
    const db = require('./neo4j-service').getNeo4jService()
    const aiProvider = require('./ai-provider')
    instance = createMemoryReasoning({
      db,
      search: require('./memory-search').getHybridSearch(),
      review: require('./memory-graph-review').getGraphReview(),
      links: require('./memory-links').getMemoryLinks(),
      entities: require('./memory-entities').getMemoryEntities(),
      indexes: require('./memory-indexes').getMemoryIndexes(),
      resolveModel: async () => {
        const chosen = chooseLocalPreset({
          ...presetLookups(),
          chatPreset: aiProvider.getAssignment('chat')?.preset,
          settings: getReasoningSettings()
        })
        if (!chosen.presetId) return chosen
        const readiness = await aiProvider.getReadiness(chosen.presetId)
        return readiness.ready ? chosen : { reason: `The local model "${chosen.presetId}" is not ready: ${readiness.reason}` }
      },
      generate: (model, prompt) => {
        // Only this preset: a fallback could be a cloud model
        const provider = aiProvider.getProvider(model.presetId, { feature: 'memory-reasoning', fallback: false })
        if (!provider) return { success: false, error: `Preset "${model.presetId}" is not available` }
        return provider.generate(prompt, { modelType: model.tier, temperature: 0.1, max_tokens: 800 })
      },
      notify: (event, payload) => require('../utils/broadcast').broadcastToOwner(event, payload)
    })
  }
  return instance
}

function updateReasoningSettings(patch, file = settingsPath()) {
  validateSettingsPatch(patch)
  const settings = { ...getReasoningSettings(file), ...patch }
  writeJsonAtomicSync(file, settings)
  console.log(`✏️ Memory reasoning settings: chat analysis ${settings.analyzeChat ? 'on' : 'off'}, preset ${settings.preset || 'automatic'} (${settings.tier})`)
  return settings
}

// The local presets the settings can choose from
function listLocalPresets() {
  return localPresetsOf(presetLookups())
}

module.exports = {
  SCAN_PAIRS,
  updateReasoningSettings,
  validateSettingsPatch,
  chooseLocalPreset,
  localPresetsOf,
  listLocalPresets,
  buildPrompt,
  parseJudgement,
  toProposals,
  createMemoryReasoning,
  getMemoryReasoning
}
