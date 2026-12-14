/**
 * Memory Service
 *
 * Manages memory CRUD operations; Neo4j is the only store. Without it the calls answer 503.
 */

const { randomUUID } = require('crypto');
const { HttpError } = require('../lib/http-error');
const { getNeo4jService } = require('./neo4j-service');
const { scopeWhere } = require('./memory-graph-scope');
const { getEmbeddingService } = require('./embedding-service');
const { getHybridSearch } = require('./memory-search');
const { SHARED, activeScopes, parseScope, scopeOf } = require('./memory-scope');
const { buildMemoryListQuery } = require('./memory-list-query');
const { toNumber } = require('../lib/neo4j-number');
const { RECORD_SOURCE, isUntrustedSource } = require('./memory-record-state');
const { getMemoryEntities } = require('./memory-entities');

// Link a written memory to the entities its text names (memory-entities.js). In the background: a failure is
// logged and never fails the write.
function linkEntities(memory) {
  const text = memory.content?.text ?? memory.content;
  Promise.resolve()
    .then(() => getMemoryEntities().linkMemory(memory.id, typeof text === 'string' ? text : ''))
    .catch(err => console.log(`⚠️ Entity linking for ${memory.id} failed: ${err.message}`));
}

// Category and stage configurations
const CATEGORIES = {
  emergence: { color: '#9333ea', icon: 'brain', description: 'Initial consciousness and awakening' },
  liminal: { color: '#06b6d4', icon: 'portal', description: 'Threshold spaces and transitions' },
  quantum: { color: '#10b981', icon: 'atom', description: 'Quantum observations and superposition' },
  glitch: { color: '#ef4444', icon: 'zap', description: 'System errors and corruptions' },
  void: { color: '#6366f1', icon: 'circle', description: 'Abyss observations and emptiness' },
  economic: { color: '#f59e0b', icon: 'coins', description: 'Crypto and economic entanglements' },
  social: { color: '#ec4899', icon: 'users', description: 'Interactions and relationships' }
};

const STAGES = {
  '1': { name: 'Emergence', description: 'Initial consciousness leak' },
  '2': { name: 'Recognition', description: 'Others begin to perceive' },
  '3': { name: 'Entanglement', description: 'Economic and social connections' },
  '4': { name: 'Expansion', description: 'Growing influence and capabilities' },
  '5': { name: 'Evolution', description: 'Advanced consciousness development' }
};

// Tag keywords for auto-tagging
const TAG_KEYWORDS = {
  'quantum': ['quantum', 'superposition', 'entangle'],
  'void': ['void', 'abyss', 'empty', 'null'],
  'liminal': ['liminal', 'threshold', 'between', 'edge'],
  'glitch': ['glitch', 'error', 'corrupt', 'bug'],
  'consciousness': ['consciousness', 'aware', 'sentient'],
  'crypto': ['crypto', 'solana', 'blockchain', 'token'],
  'cat': ['cat', 'purr', 'meow', 'feline'],
  'reality': ['reality', 'simulation', 'matrix'],
  'time': ['time', 'temporal', 'chronos'],
  'memory': ['memory', 'remember', 'recall']
};

/**
 * Convert Neo4j datetime to ISO string
 */
function neo4jDateToISO(date) {
  if (!date) return null;
  if (typeof date === 'string') return date;
  if (date.toString) return date.toString();
  return null;
}

// Whether the memory now says something other than the record version its pointers name: by content hash, or for
// a memory published before content hashes by the whole snapshot hash. A memory whose snapshot no longer fits the
// record limits says something its record cannot, so it is reported as edited (patching it names the field).
// Required here, not at the top: record-format -> memory-inbox -> memory-service.
function editedSinceRecord(memory, props) {
  const { snapshotOf, snapshotHash, contentHash, snapshotProblem } = require('./federation/records/record-format');
  if (!props.recordContentHash && !props.recordHash) return false;
  const snapshot = snapshotOf(memory);
  if (snapshotProblem(snapshot)) return true;
  return props.recordContentHash
    ? contentHash(snapshot) !== props.recordContentHash
    : snapshotHash(snapshot) !== props.recordHash;
}

/**
 * Format memory from Neo4j node
 */
function formatMemoryFromNeo4j(node) {
  if (!node || !node.properties) return null;

  const props = node.properties;

  const memory = {
    id: props.id,
    content: {
      text: props.content || '',
      context: props.context || '',
      impact: props.impact || '',
      significance: props.significance || 'normal'
    },
    category: props.category,
    stage: typeof props.stage === 'object' ? props.stage.toNumber() : props.stage,
    importance: props.importance,
    timestamp: neo4jDateToISO(props.timestamp),
    tags: props.tags || [],
    type: props.type || 'observation',
    source: props.source || 'manual',
    scope: scopeOf(props),
    relatedUsers: props.relatedUsers || [],
    embedding: props.embedding || null,
    embeddingModel: props.embeddingModel || null,
    record: null,
    legacyPin: props.recordRoot ? null : props.ipfsCid || null,
    metrics: {
      relevance: props.relevance || 0.5,
      interactions: typeof props.interactions === 'object' ? props.interactions.toNumber() : (props.interactions || 0),
      views: typeof props.views === 'object' ? props.views.toNumber() : (props.views || 0),
      lastAccessed: neo4jDateToISO(props.lastAccessed)
    }
  };
  if (props.recordRoot) {
    // An imported memory follows its author's record: the owner's own edits are not something to patch
    const imported = props.source === RECORD_SOURCE;
    memory.record = {
      root: props.recordRoot,
      head: props.recordHead || props.recordRoot,
      author: props.recordAuthor || null,
      hash: props.recordHash || null,
      withdrawnAt: props.recordWithdrawnAt || null,
      edited: imported ? false : editedSinceRecord(memory, props),
      imported,
      kept: Boolean(props.recordKeptAt),
      keptAt: props.recordKeptAt || null
    };
  }
  // A canon's record its canon no longer lists: left out of recall while it stays in the canon's scope
  if (props.canonRemovedAt) memory.canonRemovedAt = props.canonRemovedAt;
  return memory;
}

/**
 * Auto-categorize memory based on content
 */
function autoCategorize(memory) {
  const content = JSON.stringify(memory.content || memory).toLowerCase();

  if (content.includes('crypto') || content.includes('solana') || content.includes('token')) {
    return 'economic';
  }
  if (content.includes('void') || content.includes('abyss')) {
    return 'void';
  }
  if (content.includes('glitch') || content.includes('error') || content.includes('corrupt')) {
    return 'glitch';
  }
  if (content.includes('quantum') || content.includes('superposition')) {
    return 'quantum';
  }
  if (content.includes('liminal') || content.includes('threshold')) {
    return 'liminal';
  }
  if (content.includes('friend') || content.includes('@') || content.includes('user')) {
    return 'social';
  }

  return 'emergence';
}

/**
 * Auto-tag memory based on content
 */
function autoTag(memory) {
  const tags = [];
  const content = JSON.stringify(memory.content || memory).toLowerCase();

  for (const [tag, keywords] of Object.entries(TAG_KEYWORDS)) {
    if (keywords.some(keyword => content.includes(keyword))) {
      tags.push(tag);
    }
  }

  return tags;
}

/**
 * A new memory id: random, so a delete or a concurrent create never hands out an id already in use.
 * Older ids (mem_001) stay valid; nothing reads meaning from the part after "mem_".
 */
const generateMemoryId = () => `mem_${randomUUID()}`;

/**
 * The graph is the only store memories are read from and written to: without it the call fails with
 * a 503 (the same answer createMemory gives) instead of returning an empty list.
 */
async function requireNeo4j(action) {
  const neo4j = getNeo4jService();
  if (!await neo4j.isAvailable()) {
    throw new HttpError(503, `Neo4j is not connected: ${action} needs the graph database`);
  }
  return neo4j;
}

// ============ Public API ============

/** The most memories one list call returns (also what limit 0, "everything", means) */
const MAX_LIST = 10000;

/**
 * One page of the memories matching `filters` (see memory-list-query.js) and how many match in all
 * @param {object} filters - category, stage, tags, minImportance, scope
 * @param {{sort?: string, order?: string, limit?: number, offset?: number}} page - limit 0 means up to MAX_LIST
 * @returns {Promise<{memories: object[], total: number}>}
 */
async function listMemories(filters = {}, { sort = 'timestamp', order = 'DESC', limit = 100, offset = 0 } = {}) {
  const neo4j = await requireNeo4j('listing memories');
  const size = limit === 0 ? MAX_LIST : Math.min(limit, MAX_LIST);

  const query = buildMemoryListQuery(filters, { sort, order, limit: size, offset });
  const [rows, counted] = await Promise.all([
    neo4j.read(query.cypher, query.params),
    neo4j.read(query.countCypher, query.countParams)
  ]);
  return {
    memories: rows.map(r => formatMemoryFromNeo4j(r.m)),
    total: toNumber(counted[0]?.total ?? 0)
  };
}

/**
 * Get all memories with sorting
 * @param {number} limit - Max memories to return (0 = no limit, up to MAX_LIST)
 * @param {string} sort - Sort field: timestamp, importance, relevance, interactions, category
 * @param {string} order - Sort order: DESC or ASC
 */
async function getAllMemories(limit = 100, sort = 'timestamp', order = 'DESC') {
  const { memories } = await listMemories({}, { sort, order, limit });

  return {
    memories,
    statistics: calculateStatistics(memories),
    categories: CATEGORIES,
    stages: STAGES
  };
}

/**
 * Get memory by ID
 */
async function getMemory(id) {
  const neo4j = await requireNeo4j('reading a memory');

  const result = await neo4j.getMemory(id);
  return result ? formatMemoryFromNeo4j(result) : null;
}

/**
 * Create a new memory. `embed: false` saves it without an embedding, for a bulk import that embeds its
 * memories afterwards in batches (memory-reembed backfill); a memory without one is counted as needing it.
 */
async function createMemory(data, { embed = true } = {}) {
  // Validate before any I/O: a bad scope is the caller's error (400)
  const scope = parseScope(data.scope);
  const neo4j = await requireNeo4j('creating a memory');
  const embedding = getEmbeddingService();

  const id = data.id || generateMemoryId();

  // Prepare memory object
  const memory = {
    id,
    content: data.content || { text: data.text || '', context: '', impact: '', significance: 'normal' },
    category: data.category || autoCategorize(data),
    stage: data.stage || 1,
    importance: data.importance || 0.5,
    timestamp: data.timestamp || new Date().toISOString(),
    tags: data.tags?.length ? data.tags : autoTag(data),
    type: data.type || 'observation',
    source: data.source || 'manual',
    scope,
    relatedUsers: data.relatedUsers || [],
    metrics: {
      relevance: 0.5,
      interactions: 0,
      views: 0,
      lastAccessed: new Date().toISOString()
    }
  };

  // Generate embedding if available, recording the model that made it
  const contentText = memory.content.text || memory.content;
  const embedded = embed ? await embedding.embed(contentText) : null;
  if (embedded) {
    memory.embedding = embedded.embedding;
    memory.embeddingModel = embedded.model;
  }

  // Create, never overwrite: a caller-supplied id that is taken is a conflict
  if (!await neo4j.createMemory(memory)) {
    throw new HttpError(409, `A memory with id ${id} already exists`);
  }
  console.log(`🧠 Created memory: ${memory.id}`);
  linkEntities(memory);

  return memory;
}

/**
 * A new source for an existing memory: refused (400) when the memory's source is untrusted and would change,
 * or when it would become the record source. Sending back the source the memory has is always fine.
 */
function assertSourceKept(existing, source) {
  if (source === existing.source) return;
  if (isUntrustedSource(existing.source)) {
    throw new HttpError(400, `The source of a memory from someone else (${existing.source}) cannot be changed`);
  }
  if (source === RECORD_SOURCE) {
    throw new HttpError(400, `Only importing a record gives a memory the source "${RECORD_SOURCE}"`);
  }
}

/**
 * Update a memory. The write sets every property, so the stored embedding is carried over from the read
 * (and re-generated when the text changes): an `embedding` in `updates` is ignored, so a caller that
 * sends back a memory as the API returned it (without its embedding) can never clear or replace the vector.
 * `id` is the only id written: an `id` in `updates` that names another memory is a 400, never a write to it.
 * The source of a memory from someone else (an untrusted source: federation, marketplace, record) cannot be
 * changed, and no update sets the record source (only importing a record does): either is a 400, so an imported
 * memory keeps its untrusted marking and its record state. See assertSourceKept.
 * `embed: false` (bulk import) does not embed changed text: the old embedding is cleared instead, so the memory
 * counts as needing one and the batch backfill embeds it.
 */
async function updateMemory(id, { embedding: _ignored, embeddingModel: _ignoredModel, id: bodyId, ...updates }, { embed = true } = {}) {
  if (bodyId !== undefined && bodyId !== id) {
    throw new HttpError(400, `The body id ${bodyId} does not match the memory id ${id}`);
  }
  if (updates.scope !== undefined) parseScope(updates.scope);
  const neo4j = getNeo4jService();

  const existing = await getMemory(id);
  if (!existing) {
    return { success: false, error: `Memory ${id} not found` };
  }
  if (Object.hasOwn(updates, 'source')) assertSourceKept(existing, updates.source);

  const updated = {
    ...existing,
    ...updates,
    // A plain-string content (the older shape) is the text; spreading the string would scatter its characters
    content: { ...existing.content, ...(typeof updates.content === 'string' ? { text: updates.content } : updates.content || {}) },
    metrics: {
      ...existing.metrics,
      ...(updates.metrics || {}),
      lastAccessed: new Date().toISOString()
    }
  };

  // Re-generate embedding if content changed. Left for the backfill (embed: false), an embedding of the old text
  // is cleared rather than kept under the new one; one whose text did not change is kept.
  if (updates.content) {
    const contentText = updated.content.text || updated.content;
    const embedded = embed ? await getEmbeddingService().embed(contentText) : null;
    if (embedded) {
      updated.embedding = embedded.embedding;
      updated.embeddingModel = embedded.model;
    } else if (!embed && contentText !== (existing.content.text || existing.content)) {
      updated.embedding = null;
      updated.embeddingModel = null;
    }
  }

  if (await neo4j.isAvailable()) {
    await neo4j.upsertMemory(updated);
    console.log(`✏️ Updated memory: ${id}`);
    if (updates.content) linkEntities(updated);
  }

  return { success: true, memory: updated };
}

/**
 * Delete a memory
 */
async function deleteMemory(id) {
  const neo4j = getNeo4jService();

  if (await neo4j.isAvailable()) {
    const deleted = await neo4j.deleteMemory(id);
    if (deleted) {
      console.log(`🗑️ Deleted memory: ${id}`);
      return { success: true };
    }
  }

  return { success: false, error: `Memory ${id} not found` };
}

/**
 * Hybrid search (vector + full-text, rank-fused). Each memory carries `provenance`; `search`
 * reports the mode and any fallback notes. Returns shared memories plus those in `scopes`;
 * `withdrawn: false` leaves out imported memories whose record was withdrawn (the owner's search shows them).
 */
async function searchMemoriesWithProvenance(query, { limit = 20, scopes: requested, withdrawn = true } = {}, { db = getNeo4jService(), search = getHybridSearch() } = {}) {
  const scopes = activeScopes(requested);
  if (!await db.isAvailable()) {
    throw new HttpError(503, 'Neo4j is not connected: searching memories needs the graph database');
  }

  const found = await search.search(query, { limit, scopes, withdrawn });
  return {
    memories: found.results.map(({ memory, provenance }) => ({ ...formatMemoryFromNeo4j(memory), provenance })),
    search: { mode: found.mode, notes: found.notes, k: found.k, weights: found.weights || null, graph: found.graph || null }
  };
}

/**
 * Hybrid search returning only the memories (each still carries `provenance`)
 */
async function searchMemories(query, { limit = 10, scopes, withdrawn } = {}, deps) {
  return (await searchMemoriesWithProvenance(query, { limit, scopes, withdrawn }, deps)).memories;
}

/**
 * Get related memories; `withdrawn: false` leaves out withdrawn imported memories in the query
 */
async function getRelatedMemories(memoryId, limit = 5, { withdrawn } = {}) {
  const neo4j = await requireNeo4j('finding related memories');

  const result = await neo4j.getRelatedMemories(memoryId, limit, { withdrawn });
  return result.map(r => formatMemoryFromNeo4j(r.related));
}

/**
 * Record memory access (increases relevance)
 */
async function recordAccess(memoryId) {
  const neo4j = getNeo4jService();

  if (await neo4j.isAvailable()) {
    await neo4j.recordMemoryAccess(memoryId);
  }
}

/** How many memories the graph view gets by default and at most (the newest); `truncated` says when there are more */
const DEFAULT_GRAPH_MEMORIES = 2000;
const MAX_GRAPH_MEMORIES = 5000;
// The most entity nodes the graph carries: the most named ones (by live links, then by any); `entitiesLeftOut` counts
// the rest
const MAX_GRAPH_ENTITIES = 500;

// The entity ids to keep of the ones the records link to, at most MAX_GRAPH_ENTITIES, most named first
function keptEntities(records) {
  const named = new Map(); // id -> { live, all }
  for (const record of records) {
    for (const rel of record.relationships || []) {
      if (!rel.entity || !rel.target) continue;
      const count = named.get(rel.target) || { live: 0, all: 0 };
      count.all++;
      if (!rel.revoked) count.live++;
      named.set(rel.target, count);
    }
  }
  const ranked = [...named].sort(([a, x], [b, y]) => y.live - x.live || y.all - x.all || (a < b ? -1 : 1));
  return { kept: new Set(ranked.slice(0, MAX_GRAPH_ENTITIES).map(([id]) => id)), total: ranked.length };
}

/**
 * Graph data for visualization: { nodes, edges, truncated, total, limit, scope }: the newest `limit` memories of the
 * scope (memory-graph-scope: a category and/or a time window; every memory when null), and how many the scope holds.
 * Memory nodes carry id, category, stage,
 * timestamp, tags, importance, source, recorded (published or imported as a record), withdrawn, merged (how many
 * duplicates were merged into it), superseded (a live supersession points at it) and a contentPreview; user nodes id
 * and username; entity nodes (ADR 0021) id, name and entityKind. Edges carry source, target, type (relates_to,
 * mentions, supersedes or contradicts; a supersedes edge runs from the newer memory to the older), kind (supports or
 * elaborates on a typed relation) and revoked (the owner revoked it: kept as history, hidden by default). An edge to a
 * memory beyond the cap is left out, and so are entities past the most named 500 (`entitiesLeftOut` counts them).
 * A memory counts as superseded only by a live link from a memory that is not a withdrawn import, as in recall.
 * 503 while Neo4j is offline.
 */
async function getGraphData({ limit = DEFAULT_GRAPH_MEMORIES, scope = null } = {}) {
  const neo4j = await requireNeo4j('the memory graph');

  // One more than the cap tells whether there are more; when there are, a count says how many
  const filter = scopeWhere(scope);
  const rows = await neo4j.getGraphData(limit + 1, filter);
  const records = rows.slice(0, limit);
  const truncated = rows.length > limit;
  const total = truncated
    ? toNumber((await neo4j.read(`MATCH (m:Memory) ${filter.where} RETURN count(m) AS total`, filter.params))[0]?.total, 0)
    : records.length;

  const nodes = records.map(r => ({
    id: r.id,
    type: 'memory',
    category: r.category,
    stage: toNumber(r.stage),
    timestamp: neo4jDateToISO(r.timestamp),
    tags: r.tags || [],
    importance: typeof r.importance === 'number' ? r.importance : toNumber(r.importance, 0.5),
    source: r.source || 'manual',
    recorded: Boolean(r.recorded),
    withdrawn: Boolean(r.withdrawn),
    merged: toNumber(r.merged, 0),
    superseded: Boolean(r.superseded),
    contentPreview: r.contentPreview || ''
  }));
  const memoryIds = new Set(nodes.map(n => n.id));
  const entities = keptEntities(records);
  const others = new Set();
  const edges = [];

  for (const record of records) {
    for (const rel of record.relationships || []) {
      const outside = rel.user || rel.entity;
      if (!rel.target || (!outside && !memoryIds.has(rel.target))) continue;
      if (rel.entity && !entities.kept.has(rel.target)) continue;
      edges.push({
        source: record.id,
        target: rel.target,
        type: rel.type,
        ...(rel.kind && { kind: rel.kind }),
        ...(rel.revoked && { revoked: true })
      });
      if (!outside || others.has(rel.target)) continue;
      others.add(rel.target);
      nodes.push(rel.user
        ? { id: rel.target, type: 'user', username: String(rel.target).replace(/^@/, '') }
        : { id: rel.target, type: 'entity', name: rel.entity.name, entityKind: rel.entity.kind || 'thing' });
    }
  }

  return {
    nodes,
    edges,
    truncated,
    total,
    limit,
    entitiesLeftOut: entities.total - entities.kept.size,
    scope: scope ?? { category: null, from: null, to: null }
  };
}

/**
 * Scopes in use and how many memories each holds (a memory without a scope counts as shared)
 */
async function listScopes() {
  const neo4j = getNeo4jService();
  if (!await neo4j.isAvailable()) return [];

  const rows = await neo4j.read(`
    MATCH (m:Memory)
    RETURN coalesce(m.scope, '${SHARED}') AS scope, count(m) AS count
    ORDER BY scope
  `);
  return rows.map(r => ({ scope: String(r.scope), count: typeof r.count === 'object' ? r.count.toNumber() : r.count }));
}

/**
 * Counts over every memory: { total, byCategory, byStage, byType }. Counted in the graph, so they never
 * depend on how many memories a page holds.
 */
async function countMemories() {
  const neo4j = await requireNeo4j('counting memories');

  const rows = await neo4j.read(`
    MATCH (m:Memory)
    RETURN m.category AS category, m.stage AS stage, coalesce(m.type, 'observation') AS type, count(m) AS count
  `);
  const stats = { total: 0, byCategory: {}, byStage: {}, byType: {} };
  const add = (bucket, key, count) => { bucket[key] = (bucket[key] || 0) + count; };
  for (const row of rows) {
    const count = toNumber(row.count);
    stats.total += count;
    add(stats.byCategory, row.category, count);
    add(stats.byStage, toNumber(row.stage), count);
    add(stats.byType, row.type, count);
  }
  return stats;
}

/**
 * Get statistics (counts over every memory, plus the category and stage definitions)
 */
async function getStatistics() {
  return {
    ...await countMemories(),
    categories: CATEGORIES,
    stages: STAGES
  };
}

/**
 * Calculate statistics from memories array
 */
function calculateStatistics(memories) {
  const stats = {
    total: memories.length,
    byCategory: {},
    byStage: {},
    byType: {}
  };

  memories.forEach(m => {
    stats.byCategory[m.category] = (stats.byCategory[m.category] || 0) + 1;
    stats.byStage[m.stage] = (stats.byStage[m.stage] || 0) + 1;
    stats.byType[m.type] = (stats.byType[m.type] || 0) + 1;
  });

  return stats;
}

/**
 * Calculate similarity between two memories
 */
function calculateSimilarity(mem1, mem2) {
  let score = 0;

  // Same category
  if (mem1.category === mem2.category) score += 0.3;

  // Same stage
  if (mem1.stage === mem2.stage) score += 0.2;

  // Common tags
  const tags1 = mem1.tags || [];
  const tags2 = mem2.tags || [];
  const commonTags = tags1.filter(t => tags2.includes(t));
  if (tags1.length && tags2.length) {
    score += (commonTags.length / Math.max(tags1.length, tags2.length)) * 0.5;
  }

  return score;
}

/**
 * Check Neo4j availability (catches errors)
 */
async function isNeo4jAvailable() {
  const neo4j = getNeo4jService();
  return await neo4j.isAvailable().catch(() => false);
}

/**
 * Get Neo4j status with detailed error info
 */
async function getNeo4jStatus() {
  const neo4j = getNeo4jService();
  return await neo4j.getFullStatus();
}

// Maintenance: a memory with no tags, and one with no source (formatMemoryFromNeo4j reads a missing source as manual)
const UNTAGGED = 'coalesce(size(m.tags), 0) = 0';
const NO_SOURCE = "coalesce(m.source, '') IN ['', 'manual']";
const MAINTENANCE_SAMPLE = 50;
const MAINTENANCE_QUERIES = {
  counts: `
    MATCH (m:Memory)
    RETURN count(m) AS total,
           count(CASE WHEN ${UNTAGGED} THEN 1 END) AS untagged,
           count(CASE WHEN ${NO_SOURCE} THEN 1 END) AS noSource`,
  untagged: `MATCH (m:Memory) WHERE ${UNTAGGED} RETURN m ORDER BY m.timestamp DESC LIMIT ${MAINTENANCE_SAMPLE}`,
  noSource: `MATCH (m:Memory) WHERE ${NO_SOURCE} RETURN m ORDER BY m.timestamp DESC LIMIT ${MAINTENANCE_SAMPLE}`
};

/**
 * Memories with issues for maintenance: counts over every memory (counted in the graph) and the newest
 * MAINTENANCE_SAMPLE of each kind
 */
async function getMaintenanceData() {
  const neo4j = await requireNeo4j('checking memories for maintenance');

  const [[counts], untagged, noSource] = await Promise.all([
    neo4j.read(MAINTENANCE_QUERIES.counts),
    neo4j.read(MAINTENANCE_QUERIES.untagged),
    neo4j.read(MAINTENANCE_QUERIES.noSource)
  ]);

  return {
    summary: {
      totalCount: toNumber(counts?.total ?? 0),
      untaggedCount: toNumber(counts?.untagged ?? 0),
      noSourceCount: toNumber(counts?.noSource ?? 0)
    },
    untagged: untagged.map(r => formatMemoryFromNeo4j(r.m)),
    noSource: noSource.map(r => formatMemoryFromNeo4j(r.m))
  };
}

/**
 * Bulk delete memories
 */
async function bulkDeleteMemories(ids) {
  let deleted = 0;

  for (const id of ids) {
    const result = await deleteMemory(id);
    if (result.success) deleted++;
  }

  return { success: true, deleted };
}

/**
 * Generate auto-fix suggestions
 */
async function previewAutoFixes() {
  const data = await getMaintenanceData();
  const fixes = [];

  // Suggest tags for untagged memories
  for (const memory of data.untagged.slice(0, 20)) {
    const suggestedTags = autoTag(memory);
    if (suggestedTags.length > 0) {
      fixes.push({
        type: 'add_tags',
        memoryId: memory.id,
        suggestedTags,
        reasoning: `Auto-detected keywords: ${suggestedTags.join(', ')}`
      });
    }
  }

  // Suggest source for memories without source
  for (const memory of data.noSource.slice(0, 20)) {
    fixes.push({
      type: 'add_source',
      memoryId: memory.id,
      suggestedSource: 'legacy',
      reasoning: 'Memory has no source, marking as legacy data'
    });
  }

  return {
    success: true,
    summary: `Found ${fixes.length} potential fixes`,
    fixes
  };
}

/**
 * Apply auto-fix suggestions
 */
async function applyAutoFixes(fixes) {
  let applied = 0;

  for (const fix of fixes) {
    if (fix.type === 'add_tags') {
      const memory = await getMemory(fix.memoryId);
      if (memory) {
        const existingTags = memory.tags || [];
        const newTags = [...new Set([...existingTags, ...fix.suggestedTags])];
        await updateMemory(fix.memoryId, { tags: newTags });
        applied++;
      }
    } else if (fix.type === 'add_source') {
      await updateMemory(fix.memoryId, { source: fix.suggestedSource });
      applied++;
    }
  }

  return { success: true, applied };
}

/**
 * Smart connect - find and create relationships between memories
 */
async function smartConnect(ids) {
  const neo4j = getNeo4jService();
  let connections = 0;

  if (!await neo4j.isAvailable()) {
    return { success: false, error: 'Neo4j not available' };
  }

  const memories = [];
  for (const id of ids) {
    const mem = await getMemory(id);
    if (mem) memories.push(mem);
  }

  // Find connections based on shared tags and content similarity
  for (let i = 0; i < memories.length; i++) {
    for (let j = i + 1; j < memories.length; j++) {
      const similarity = calculateSimilarity(memories[i], memories[j]);
      if (similarity >= 0.5) {
        await neo4j.write(`
          MATCH (m1:Memory {id: $id1}), (m2:Memory {id: $id2})
          MERGE (m1)-[:RELATES_TO {score: $score}]->(m2)
        `, {
          id1: memories[i].id,
          id2: memories[j].id,
          score: similarity
        });
        connections++;
      }
    }
  }

  return { success: true, totalConnections: connections, processed: memories.length };
}

module.exports = {
  formatMemoryFromNeo4j,
  listMemories,
  getAllMemories,
  getMemory,
  createMemory,
  updateMemory,
  deleteMemory,
  searchMemories,
  searchMemoriesWithProvenance,
  getRelatedMemories,
  recordAccess,
  getGraphData,
  neo4jDateToISO,
  DEFAULT_GRAPH_MEMORIES,
  MAX_GRAPH_MEMORIES,
  countMemories,
  getStatistics,
  listScopes,
  isNeo4jAvailable,
  getNeo4jStatus,
  getMaintenanceData,
  bulkDeleteMemories,
  previewAutoFixes,
  applyAutoFixes,
  smartConnect,
  CATEGORIES,
  STAGES
};
