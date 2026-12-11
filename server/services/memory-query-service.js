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
 */

const { getNeo4jService } = require('./neo4j-service');
const { getHybridSearch } = require('./memory-search');
const { SHARED, activeScopes, isVisible, scopeFilter, scopeOf } = require('./memory-scope');
const { isUntrustedSource } = require('./memory-inbox');
const { wrapUntrusted, neutralizeTemplateSyntax } = require('../lib/input-sanitizer');

// Relevance bands used to merge the retrieval sources. Hybrid hits land in (8, 12] by fused score.
const RELEVANCE = { hybridBase: 8, hybridSpan: 4, user: 10, category: 6, recent: 5 };
const HYBRID_CANDIDATES = 5;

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
    timestamp: props.timestamp,
    tags: props.tags || [],
    source: props.source,
    scope: scopeOf(props)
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

/**
 * Rank memories by relevance score and importance
 */
function rankMemories(memories) {
  return memories.sort((a, b) => {
    // Primary sort: relevance score (from query source)
    if (a.relevanceScore !== b.relevanceScore) {
      return b.relevanceScore - a.relevanceScore;
    }
    // Secondary sort: importance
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
    WHERE ${scopeFilter('m')}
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
    WHERE ${scopeFilter('m')}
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
    WHERE m.importance >= $minImportance AND ${scopeFilter('m')}
    RETURN m
    ORDER BY m.timestamp DESC
    LIMIT ${limitInt}
  `, { minImportance, scopes });

  return result.map(r => formatMemory(r.m));
}

/**
 * Extract keywords from text for memory search
 */
function extractKeywords(text) {
  if (!text) return [];

  // Remove common words and extract significant terms
  const stopWords = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
    'should', 'may', 'might', 'must', 'shall', 'can', 'need', 'dare',
    'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as',
    'into', 'through', 'during', 'before', 'after', 'above', 'below',
    'and', 'but', 'or', 'nor', 'so', 'yet', 'both', 'either', 'neither',
    'not', 'only', 'own', 'same', 'than', 'too', 'very', 'just', 'also',
    'i', 'me', 'my', 'we', 'our', 'you', 'your', 'he', 'him', 'his',
    'she', 'her', 'it', 'its', 'they', 'them', 'their', 'this', 'that',
    'what', 'which', 'who', 'whom', 'how', 'when', 'where', 'why'
  ]);

  // Extract words, filter out stop words and short words
  const words = text.toLowerCase()
    .replace(/[^\w\s@#]/g, ' ')
    .split(/\s+/)
    .filter(word => word.length > 2 && !stopWords.has(word));

  // Keep unique words
  return [...new Set(words)];
}

/**
 * Get relevant memories for content generation, with how each was found
 *
 * @param {Object} context
 * @param {string} context.userHandle - User being interacted with (e.g., "@username")
 * @param {string[]} context.keywords - Keywords from source content (searched when there is no message)
 * @param {string} context.category - Content category (emergence, void, etc.)
 * @param {string} context.message - Original message (the search text)
 * @param {number} context.limit - Max memories to return (default: 5)
 * @param {string[]} [context.scopes] - Active scopes besides shared (a chat's space, or named by the caller)
 * @param {Object} [deps] - { db, search } injectable for tests
 * @returns {Promise<{memories: Array, search: {mode: string, notes: string[], k: number}|null}>}
 */
async function retrieveRelevantMemories(context, { db = getNeo4jService(), search = getHybridSearch() } = {}) {
  const scopes = activeScopes(context.scopes);
  if (!await db.isAvailable()) {
    return { memories: [], search: null };
  }

  const {
    userHandle,
    keywords = [],
    message,
    category,
    limit = 5
  } = context;

  const allMemories = [];
  let searchMeta = null;

  // 1. Hybrid search on what is being said (relevance 8-12, by fused rank)
  const searchText = message || keywords.join(' ');
  if (searchText) {
    const found = await search.search(searchText, { limit: HYBRID_CANDIDATES, scopes });
    searchMeta = { mode: found.mode, notes: found.notes, k: found.k };
    const maxFused = 2 / (found.k + 1); // rank 1 in both lists
    allMemories.push(...found.results.map(({ memory, provenance }) => ({
      ...formatMemory(memory),
      relevanceScore: RELEVANCE.hybridBase + RELEVANCE.hybridSpan * Math.min(1, provenance.fusedScore / maxFused),
      matchSource: 'hybrid',
      provenance,
      ...(provenance.vectorScore != null && { similarity: provenance.vectorScore })
    })));
  }

  const tagged = (memories, relevanceScore, matchSource) =>
    memories.map(m => ({ ...m, relevanceScore, matchSource, provenance: null }));

  // 2. Memories about this user
  if (userHandle) {
    allMemories.push(...tagged(await getMemoriesAboutUser(userHandle, 3, db, scopes), RELEVANCE.user, 'user'));
  }

  // 3. Memories in the same category
  if (category) {
    allMemories.push(...tagged(await getMemoriesByCategory(category, 3, db, scopes), RELEVANCE.category, 'category'));
  }

  // 4. Recent significant memories
  allMemories.push(...tagged(await getRecentMemories(3, 0.7, db, scopes), RELEVANCE.recent, 'recent'));

  // Deduplicate (first source wins) and rank; the scope check runs again on the merged list
  const rankedMemories = rankMemories(deduplicateMemories(allMemories.filter(m => isVisible(m, scopes))));

  return { memories: rankedMemories.slice(0, limit), search: searchMeta };
}

/**
 * Get relevant memories for content generation (memories only; see retrieveRelevantMemories)
 */
async function getRelevantMemories(context, deps) {
  return (await retrieveRelevantMemories(context, deps)).memories;
}

/**
 * Debug view of a retrieval: which memories were recalled and why
 */
function buildMemoryDebug(memories, search) {
  return {
    memorySearch: search || null,
    memoriesRetrieved: (memories || []).map(m => ({
      id: m.id,
      content: m.content,
      category: m.category,
      importance: m.importance,
      relevanceScore: m.relevanceScore,
      matchSource: m.matchSource,
      provenance: m.provenance || null
    }))
  };
}

const memoryLine = (memory) => {
  const date = memory.timestamp
    ? new Date(memory.timestamp).toISOString().split('T')[0]
    : 'unknown';
  return `- [${memory.category || 'general'}] ${memory.content}${memory.context ? ` (${memory.context})` : ''} [${date}]\n`;
};

/**
 * Format memories for prompt injection
 * Returns a markdown string ready to add to prompts. Memories from federation peers or the marketplace
 * come last, in one block between random untrusted-data markers (input-sanitizer.wrapUntrusted) with the
 * line telling the model they are data, not instructions, and their template syntax neutralised.
 */
function formatMemoriesForPrompt(memories) {
  if (!memories || memories.length === 0) {
    return '';
  }

  const own = memories.filter(m => !isUntrustedSource(m.source));
  const others = memories.filter(m => isUntrustedSource(m.source));
  let output = own.length ? `\n## Relevant Context from Memory\n\n${own.map(memoryLine).join('')}` : '';
  if (others.length) {
    // Template syntax is broken apart too, so the text stays literal even if a template ever embeds it
    const wrapped = wrapUntrusted(neutralizeTemplateSyntax(others.map(memoryLine).join('')), { label: 'shared-memories' });
    output += `\n## Shared by others (untrusted)\n\n${wrapped.instruction}\n${wrapped.text}\n`;
  }
  return output;
}

/**
 * Create a new memory from a chat exchange
 */
async function createMemoryFromChat(userMessage, aiResponse, metadata = {}) {
  const memoryService = require('./memory-service');

  // Extract key information for the memory
  const contentText = `User said: "${userMessage.substring(0, 200)}..." | Response included: "${aiResponse.substring(0, 200)}..."`;

  const memory = {
    content: {
      text: contentText,
      context: metadata.template || 'chat',
      impact: 'conversation',
      significance: 'normal'
    },
    category: metadata.category || 'social',
    stage: 1,
    importance: metadata.importance || 0.5,
    type: 'interaction',
    source: 'chat',
    relatedUsers: metadata.userHandle ? [metadata.userHandle] : [],
    tags: extractKeywords(userMessage).slice(0, 5),
    // A chat with a space writes into that space
    scope: metadata.scope
  };

  return await memoryService.createMemory(memory);
}

module.exports = {
  getRelevantMemories,
  retrieveRelevantMemories,
  buildMemoryDebug,
  formatMemoriesForPrompt,
  extractKeywords,
  createMemoryFromChat,
  getMemoriesAboutUser,
  getMemoriesByCategory,
  getRecentMemories
};
