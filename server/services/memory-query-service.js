/**
 * Memory Query Service
 *
 * Provides intelligent memory retrieval for content generation context.
 * Uses Neo4j graph queries to find relevant memories based on:
 * - What we're talking about: hybrid search (vector index + full-text index, fused by rank;
 *   see memory-search.js), each result carrying its provenance
 * - Users (who we're talking to)
 * - Category and recent high-importance memories
 *
 * Every source returns shared memories plus memories in the caller's active scopes (memory-scope.js):
 * the scope filter is in each query, and the merged list is checked again before it is returned.
 * An imported memory whose record its author withdrew is left out unless the owner kept it
 * (memory-record-state.isWithdrawnImport). Like the scope filter, that check is in each query, before its
 * LIMIT, so a withdrawn memory never takes the place of one that can be recalled; the merged list is checked
 * again.
 *
 * Scoring (memory-scoring.js): each memory's match level, reduced by recency decay that importance shields,
 * gives `relevanceScore` in [0, 1], with the parts in `scoring`. A caller that passes `budgetTokens` (chat) gets
 * the memories that fit that budget instead of a fixed count, and `selection` says what was left out and why.
 */

const { getNeo4jService } = require('./neo4j-service');
const { getHybridSearch } = require('./memory-search');
const { getRetrievalSettings } = require('./memory-retrieval-settings');
const { scoreMemory, selectForContext, timeOf } = require('./memory-scoring');
const { citeInstruction, neutralizeLabels } = require('./memory-citations');
const { estimateTokens } = require('../lib/token-estimate');
const { SHARED, CANON_PREFIX, activeScopes, isVisible, scopeFilter, scopeOf } = require('./memory-scope');
const { isUntrustedSource, isWithdrawnImport, notWithdrawnImport } = require('./memory-record-state');
const { wrapUntrusted, neutralizeTemplateSyntax } = require('../lib/input-sanitizer');
const { createMemoryLinks } = require('./memory-links');

// Match levels of the retrieval sources, in [0, 1]. A hybrid hit lands in (2/3, 1] by its fused score.
const MATCH = { hybridBase: 2 / 3, hybridSpan: 1 / 3, user: 5 / 6, category: 1 / 2, recent: 5 / 12 };
const HYBRID_CANDIDATES = 5;
// The most memories a budgeted recall searches for: more than fit, so the budget has a choice
const MAX_BUDGET_CANDIDATES = 50;
// A superseded memory keeps this share of its score: still recalled (marked) when nothing better fits, so the
// model can tell how an understanding changed, but below a memory of the same match that is still current
const SUPERSEDED_WEIGHT = 0.5;

// Mark the memories a newer one supersedes (memory-links.js): `supersededBy` [{ id, timestamp }], counting only newer
// memories in the active scopes that are not withdrawn imports. Recall goes on unmarked if the lookup fails.
async function markSuperseded(memories, db, scopes) {
  if (!memories.length) return memories;
  const newer = await createMemoryLinks({ db, log: () => {} }).supersededBy(memories.map(m => m.id), { scopes }).catch(err => {
    console.log(`⚠️ Memory recall: supersession lookup failed (${err.message}); recalling without it`);
    return new Map();
  });
  return memories.map(m => (newer.get(m.id)?.length ? { ...m, supersededBy: newer.get(m.id) } : m));
}

// A Neo4j DateTime (or an ISO string) as an ISO string; what cannot be read is passed on as it was
const isoOf = (value) => {
  const ms = timeOf(value);
  return ms === null ? value ?? null : new Date(ms).toISOString();
};

/**
 * Format memory from Neo4j result
 */
function formatMemory(memoryNode) {
  const props = memoryNode.properties || memoryNode;

  return {
    id: props.id,
    content: typeof props.content === 'string' ? props.content : props.content?.text || '',
    context: props.context || props.content?.context || '',
    category: props.category,
    importance: props.importance,
    timestamp: isoOf(props.timestamp),
    tags: props.tags || [],
    source: props.source,
    scope: scopeOf(props),
    // The record marks isWithdrawnImport reads, only when set
    ...(props.recordWithdrawnAt && { recordWithdrawnAt: props.recordWithdrawnAt }),
    ...(props.recordKeptAt && { recordKeptAt: props.recordKeptAt }),
    ...(props.canonRemovedAt && { canonRemovedAt: props.canonRemovedAt })
  };
}

/**
 * Deduplicate memories by ID
 */
function deduplicateMemories(memories) {
  const seen = new Set();
  return memories.filter(m => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

const isCanonLayer = (m) => typeof m.scope === 'string' && m.scope.startsWith(CANON_PREFIX);
const sameText = (m) => String(m.content || '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The owner's local layer wins over subscribed canons (ADR 0028): a canon memory that says what a local memory in
 * the same recall says (the same text, ignoring case and spacing) is left out, and of two canon memories saying
 * the same, the first stays
 */
function preferLocalLayer(memories) {
  const said = new Set(memories.filter(m => !isCanonLayer(m)).map(sameText));
  return memories.filter(m => {
    if (!isCanonLayer(m)) return true;
    const text = sameText(m);
    if (said.has(text)) return false;
    said.add(text);
    return true;
  });
}

/**
 * Rank memories by relevance score, then the local layer before canons, then importance
 */
function rankMemories(memories) {
  return memories.sort((a, b) => {
    // Primary sort: relevance score (from query source)
    if (a.relevanceScore !== b.relevanceScore) {
      return b.relevanceScore - a.relevanceScore;
    }
    if (isCanonLayer(a) !== isCanonLayer(b)) return isCanonLayer(a) ? 1 : -1;
    // Then importance
    return (b.importance || 0) - (a.importance || 0);
  });
}

/**
 * Get memories about a specific user
 */
async function getMemoriesAboutUser(userHandle, limit = 3, neo4j = getNeo4jService(), scopes = [SHARED]) {

  const normalizedHandle = userHandle.startsWith('@') ? userHandle : `@${userHandle}`;
  const limitInt = Math.floor(limit);

  const result = await neo4j.read(`
    MATCH (m:Memory)-[:MENTIONS]->(u:User {handle: $userHandle})
    WHERE ${scopeFilter('m')} AND ${notWithdrawnImport('m')}
    RETURN m
    ORDER BY m.timestamp DESC
    LIMIT ${limitInt}
  `, { userHandle: normalizedHandle, scopes });

  return result.map(r => formatMemory(r.m));
}

/**
 * Get memories by category
 */
async function getMemoriesByCategory(category, limit = 3, neo4j = getNeo4jService(), scopes = [SHARED]) {
  const limitInt = Math.floor(limit);

  const result = await neo4j.read(`
    MATCH (m:Memory {category: $category})
    WHERE ${scopeFilter('m')} AND ${notWithdrawnImport('m')}
    RETURN m
    ORDER BY m.importance DESC, m.timestamp DESC
    LIMIT ${limitInt}
  `, { category, scopes });

  return result.map(r => formatMemory(r.m));
}

/**
 * Get recent high-importance memories
 */
async function getRecentMemories(limit = 3, minImportance = 0.7, neo4j = getNeo4jService(), scopes = [SHARED]) {
  const limitInt = Math.floor(limit);

  const result = await neo4j.read(`
    MATCH (m:Memory)
    WHERE m.importance >= $minImportance AND ${scopeFilter('m')} AND ${notWithdrawnImport('m')}
    RETURN m
    ORDER BY m.timestamp DESC
    LIMIT ${limitInt}
  `, { minImportance, scopes });

  return result.map(r => formatMemory(r.m));
}

/**
 * Get relevant memories for content generation, with how each was found and how it scored
 *
 * @param {Object} context
 * @param {string} context.userHandle - User being interacted with (e.g., "@username")
 * @param {string[]} context.keywords - Keywords from source content (searched when there is no message)
 * @param {string} context.category - Content category (emergence, void, etc.)
 * @param {string} context.message - Original message (the search text)
 * @param {number} context.limit - Max memories to return (default: 5); ignored with budgetTokens
 * @param {number} [context.budgetTokens] - Choose memories to fit this many prompt tokens (settings' count cap
 *   and relevance floor apply) instead of returning `limit`
 * @param {string[]} [context.scopes] - Active scopes besides shared (a chat's space, or named by the caller)
 * @param {Object} [deps] - { db, search, settings, now } injectable for tests
 * @returns {Promise<{memories: Array, search: object|null, selection: object|null}>}
 */
async function retrieveRelevantMemories(context, { db = getNeo4jService(), search = getHybridSearch(), settings = getRetrievalSettings(), now = Date.now() } = {}) {
  const scopes = activeScopes(context.scopes);
  if (!await db.isAvailable()) {
    return { memories: [], search: null, selection: null };
  }

  const {
    userHandle,
    keywords = [],
    message,
    category,
    limit = 5,
    budgetTokens
  } = context;
  const budgeted = Number.isFinite(budgetTokens) && budgetTokens > 0;
  const { maxMemories, minRelativeScore } = settings.context;

  const allMemories = [];
  let searchMeta = null;

  // 1. Hybrid search on what is being said (match 2/3 to 1, by fused rank)
  const searchText = message || keywords.join(' ');
  if (searchText) {
    const searchLimit = budgeted ? Math.min(MAX_BUDGET_CANDIDATES, maxMemories * 2) : HYBRID_CANDIDATES;
    const found = await search.search(searchText, { limit: searchLimit, scopes, withdrawn: false });
    searchMeta = { mode: found.mode, notes: found.notes, k: found.k, weights: found.weights || null, graph: found.graph || null };
    // Rank 1 in both the vector and the text list; a graph rank on top of that is capped at a full match
    const maxFused = ((found.weights?.vector ?? 1) + (found.weights?.text ?? 1)) / (found.k + 1);
    allMemories.push(...found.results.map(({ memory, provenance }) => ({
      ...formatMemory(memory),
      match: MATCH.hybridBase + MATCH.hybridSpan * Math.min(1, provenance.fusedScore / maxFused),
      matchSource: 'hybrid',
      provenance,
      ...(provenance.vectorScore != null && { similarity: provenance.vectorScore })
    })));
  }

  const tagged = (memories, match, matchSource) =>
    memories.map(m => ({ ...m, match, matchSource, provenance: null }));

  // 2. Memories about this user
  if (userHandle) {
    allMemories.push(...tagged(await getMemoriesAboutUser(userHandle, 3, db, scopes), MATCH.user, 'user'));
  }

  // 3. Memories in the same category
  if (category) {
    allMemories.push(...tagged(await getMemoriesByCategory(category, 3, db, scopes), MATCH.category, 'category'));
  }

  // 4. Recent significant memories
  allMemories.push(...tagged(await getRecentMemories(3, 0.7, db, scopes), MATCH.recent, 'recent'));

  // Deduplicate (first source wins), score and rank; the scope and withdrawn checks run again on the merged list
  const recallable = allMemories.filter(m => isVisible(m, scopes) && !isWithdrawnImport(m));
  const marked = await markSuperseded(preferLocalLayer(deduplicateMemories(recallable)), db, scopes);
  const scored = marked.map(({ match, ...m }) => {
    const { score, ...scoring } = scoreMemory(m, match, settings.recency, now);
    if (!m.supersededBy) return { ...m, relevanceScore: score, scoring };
    return { ...m, relevanceScore: score * SUPERSEDED_WEIGHT, scoring: { ...scoring, superseded: SUPERSEDED_WEIGHT } };
  });
  const rankedMemories = rankMemories(scored);

  if (!budgeted) {
    return { memories: rankedMemories.slice(0, limit), search: searchMeta, selection: null };
  }
  // Headings, the untrusted-data wrapper and the citation line come out of the budget first
  const overheadTokens = promptOverheadTokens({ cite: settings.citations.enabled });
  const { selected, dropped, usedTokens } = selectForContext(rankedMemories, {
    budgetTokens: Math.max(0, budgetTokens - overheadTokens), maxMemories, minRelativeScore, cost: memoryTokens
  });
  return {
    memories: selected,
    search: searchMeta,
    selection: {
      budgetTokens, usedTokens: usedTokens + overheadTokens, overheadTokens, maxMemories, minRelativeScore,
      considered: rankedMemories.length, dropped
    }
  };
}

/**
 * Get relevant memories for content generation (memories only; see retrieveRelevantMemories)
 */
async function getRelevantMemories(context, deps) {
  return (await retrieveRelevantMemories(context, deps)).memories;
}

/**
 * Debug view of a retrieval: which memories were recalled, why, how they scored and what the budget left out
 */
function buildMemoryDebug(memories, search, selection = null) {
  return {
    memorySearch: search || null,
    memorySelection: selection || null,
    memoriesRetrieved: (memories || []).map(m => ({
      id: m.id,
      ...(m.ref && { ref: m.ref, label: m.label }),
      content: m.content,
      category: m.category,
      importance: m.importance,
      relevanceScore: m.relevanceScore,
      scoring: m.scoring || null,
      ...(m.tokens !== undefined && { tokens: m.tokens }),
      matchSource: m.matchSource,
      provenance: m.provenance || null
    }))
  };
}

// One memory as a prompt line. A labelled memory (citations on) shows its label, and label-like brackets in its
// text become parentheses so the text cannot pass for a label.
const memoryLine = (memory) => {
  const date = memory.timestamp ? isoOf(memory.timestamp) : null;
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : 'unknown';
  const labelled = Boolean(memory.label);
  const text = (value) => (labelled ? neutralizeLabels(value) : value);
  const label = labelled ? `[${memory.label}] ` : '';
  // A superseded memory says so, with the date of the newest memory that replaced it
  const newer = memory.supersededBy?.[0]?.timestamp;
  const superseded = memory.supersededBy?.length
    ? ` (superseded${typeof newer === 'string' && /^\d{4}-\d{2}-\d{2}/.test(newer) ? ` on ${newer.slice(0, 10)}` : ''} by newer understanding)`
    : '';
  return `- ${label}[${memory.category || 'general'}] ${text(memory.content)}${memory.context ? ` (${text(memory.context)})` : ''} [${day}]${superseded}\n`;
};

// A memory's estimated tokens in the prompt, label included (sized for a two-digit label)
const memoryTokens = (memory) => estimateTokens(memoryLine({ ...memory, label: 'M00-xxxx' }));

// What the memory block costs besides its lines: both headings, the untrusted-data wrapper and, with citations,
// the citation line. Counted as if memories of both kinds were sent, so the budget is never overrun.
const promptOverheadTokens = ({ cite }) => {
  const blank = { content: '', category: 'general', label: 'M00-xxxx' };
  const sample = [{ ...blank, source: 'manual' }, { ...blank, source: 'federation' }];
  const whole = estimateTokens(formatMemoriesForPrompt(sample, { cite }));
  return Math.max(0, whole - sample.reduce((n, m) => n + memoryTokens(m), 0));
};

/**
 * Format memories for prompt injection
 * Returns a markdown string ready to add to prompts. Memories from federation peers or the marketplace
 * come last, in one block between random untrusted-data markers (input-sanitizer.wrapUntrusted) with the
 * line telling the model they are data, not instructions, and their template syntax neutralised.
 * With `cite`, memories with a `label` (memory-citations.assignRefs) show it and a closing line asks the model
 * to cite the labels it draws on.
 */
function formatMemoriesForPrompt(memories, { cite = false } = {}) {
  if (!memories || memories.length === 0) {
    return '';
  }

  const own = memories.filter(m => !isUntrustedSource(m.source));
  const others = memories.filter(m => isUntrustedSource(m.source));
  // Labels are shown only when the model is asked to cite them
  const line = cite ? memoryLine : (m) => memoryLine({ ...m, label: undefined });
  let output = own.length ? `\n## Relevant Context from Memory\n\n${own.map(line).join('')}` : '';
  if (others.length) {
    // Template syntax is broken apart too, so the text stays literal even if a template ever embeds it
    const wrapped = wrapUntrusted(neutralizeTemplateSyntax(others.map(line).join('')), { label: 'shared-memories' });
    output += `\n## Shared by others (untrusted)\n\n${wrapped.instruction}\n${wrapped.text}\n`;
  }
  const tagged = memories.find(m => m.label);
  if (cite && tagged) {
    output += `\n${citeInstruction(tagged.label.split('-')[1])}\n`;
  }
  return output;
}

module.exports = {
  preferLocalLayer,
  getRelevantMemories,
  retrieveRelevantMemories,
  buildMemoryDebug,
  formatMemoriesForPrompt,
  memoryTokens
};
