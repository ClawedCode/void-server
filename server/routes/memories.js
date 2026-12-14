/**
 * Memory API Routes
 *
 * Provides REST endpoints for memory CRUD operations and graph visualization.
 */

const express = require('express');
const router = express.Router();
const memoryService = require('../services/memory-service');
const memoryQueryService = require('../services/memory-query-service');
const { getEmbeddingService } = require('../services/embedding-service');
const { getNeo4jService } = require('../services/neo4j-service');
const audit = require('../services/audit-log');
// HttpErrors (bad scopes, validation) answer with their status through the error handler
const { parseLimit, parsePage, pageResult } = require('../lib/pagination');
const { parseMemoryFilters, parseMemorySort } = require('../services/memory-list-query');
const { createHygieneRouter } = require('./memory-hygiene');
const { createInboxRouter } = require('./memory-inbox');
const { createMemoryGraphRouter } = require('./memory-graph');
const { parseScopeList } = require('../services/memory-scope');
const retrievalSettings = require('../services/memory-retrieval-settings');
const { HttpError } = require('../lib/http-error');

// Responses never carry a memory's embedding (thousands of numbers each, of no use to a client). It is
// dropped here only: the services keep it, since updateMemory writes back the vector it read.
const withoutEmbedding = (memory) => {
  if (!memory || typeof memory !== 'object') return memory;
  const { embedding: _embedding, ...rest } = memory;
  return rest;
};
const withoutEmbeddings = (memories) => (memories || []).map(withoutEmbedding);

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 10000;

// GET /api/memories?limit=&offset=&sort=&order= plus the /filter filters - One page of memories, newest
// first. limit defaults to 100; limit=0 means every match (up to 10000), for callers that want the whole
// set. `total` counts the matches; `statistics` counts every memory, whatever the filters and page.
router.get('/', async (req, res) => {
  const all = req.query.limit === '0';
  const page = parsePage(all ? { ...req.query, limit: undefined } : req.query, { defaultLimit: DEFAULT_LIST_LIMIT, maxLimit: MAX_LIST_LIMIT });
  if (all) page.limit = 0;
  const filters = parseMemoryFilters(req.query);
  const { sort, order } = parseMemorySort(req.query);

  const [{ memories, total }, statistics] = await Promise.all([
    memoryService.listMemories(filters, { sort, order, ...page }),
    memoryService.countMemories()
  ]);
  const { items, ...paging } = pageResult({ items: memories, total }, page);

  res.json({
    success: true,
    memories: withoutEmbeddings(items),
    statistics,
    categories: memoryService.CATEGORIES,
    stages: memoryService.STAGES,
    ...paging
  });
});

const MAX_QUERY_LENGTH = 2000;
const MAX_SEARCH_LIMIT = 100;
const DEFAULT_FILTER_LIMIT = 50;
const MAX_RECALL_LIMIT = 100; // /context and /:id/related: a larger limit means this many
const MAX_FILTER_LIMIT = 500;

// GET /api/memories/search?q=&limit=&scopes= - Hybrid search (vector + full-text, rank-fused) with provenance.
// Returns shared memories plus those in the comma-separated scopes (e.g. scopes=space:work,person:ana).
router.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  if (!q) {
    return res.status(400).json({ success: false, error: 'Query parameter "q" required' });
  }
  if (q.length > MAX_QUERY_LENGTH) {
    return res.status(400).json({ success: false, error: `Query must be at most ${MAX_QUERY_LENGTH} characters` });
  }
  const limit = parseLimit(req.query.limit, { fallback: 20, max: MAX_SEARCH_LIMIT });
  const scopes = parseScopeList(req.query.scopes);

  const { memories, search } = await memoryService.searchMemoriesWithProvenance(q, { limit, scopes });

  res.json({
    success: true,
    query: q,
    count: memories.length,
    memories: withoutEmbeddings(memories),
    search
  });
});

// GET /api/memories/filter?category=&stage=&tags=&minImportance=&scope=&sort=&order=&limit=&offset=
// Every filter runs in the query, so `total` counts all matches; most important first by default.
router.get('/filter', async (req, res) => {
  const filters = parseMemoryFilters(req.query);
  const { sort, order } = parseMemorySort(req.query, 'importance');
  const page = parsePage(req.query, { defaultLimit: DEFAULT_FILTER_LIMIT, maxLimit: MAX_FILTER_LIMIT });

  const { memories, total } = await memoryService.listMemories(filters, { sort, order, ...page });
  const { items, ...paging } = pageResult({ items: memories, total }, page);

  res.json({
    success: true,
    filters,
    count: items.length,
    memories: withoutEmbeddings(items),
    ...paging
  });
});

// GET /api/memories/stats - Statistics
router.get('/stats', async (req, res) => {

  const stats = await memoryService.getStatistics();

  res.json({
    success: true,
    ...stats
  });
});

// GET /api/memories/graph - Graph data for visualization: the newest memories (up to `limit`; `truncated`
// when there are more), with only the fields the graph shows
router.get('/graph', async (req, res) => {

  const graphData = await memoryService.getGraphData();

  console.log(`✅ Graph data: ${graphData.nodes.length} nodes, ${graphData.edges.length} edges${graphData.truncated ? ` (newest ${graphData.limit} memories)` : ''}`);

  res.json({
    success: true,
    ...graphData
  });
});

// GET /api/memories/status - Neo4j connection status
router.get('/status', async (req, res) => {

  const neo4jStatus = await memoryService.getNeo4jStatus();

  res.json({
    success: true,
    neo4j: neo4jStatus
  });
});

// GET /api/memories/config - Get Neo4j configuration
router.get('/config', (req, res) => {

  const neo4j = getNeo4jService();
  const config = neo4j.getConfig();

  res.json({
    success: true,
    config
  });
});

// PUT /api/memories/config - Update Neo4j configuration
router.put('/config', async (req, res) => {

  const neo4j = getNeo4jService();
  const result = await neo4j.updateConfig(req.body);
  audit.record(req, 'config.memories', null, { fields: Object.keys(req.body || {}), connected: result.connected === true });

  res.json({
    success: result.connected,
    message: result.connected ? 'Connected successfully' : result.error,
    config: neo4j.getConfig()
  });
});

// POST /api/memories/toggle - Toggle memory system on/off
router.post('/toggle', (req, res) => {
  const { enabled } = req.body;

  const neo4j = getNeo4jService();
  const newState = neo4j.setMemoryEnabled(enabled);

  res.json({
    success: true,
    memoryEnabled: newState,
    message: `Memory system ${newState ? 'enabled' : 'disabled'}`
  });
});

// GET /api/memories/retrieval - Recall tuning: graph traversal, recency decay, context budget, citations
router.get('/retrieval', (req, res) => {
  res.json({ success: true, settings: retrievalSettings.getRetrievalSettings(), defaults: retrievalSettings.DEFAULTS });
});

// PUT /api/memories/retrieval - Change recall tuning ({ graph?, recency?, context?, citations? }, any subset of fields)
router.put('/retrieval', (req, res) => {
  const result = retrievalSettings.updateRetrievalSettings(req.body);
  if (!result.success) throw new HttpError(400, result.error);
  audit.record(req, 'memory.retrieval.settings', null, { groups: Object.keys(req.body) });
  res.json({ success: true, settings: result.settings, defaults: retrievalSettings.DEFAULTS });
});

// GET /api/memories/context - Get relevant memories for chat context (shared plus ?scopes=)
router.get('/context', async (req, res) => {
  const { message, user, category } = req.query;
  const scopes = parseScopeList(req.query.scopes);
  const limit = parseLimit(req.query.limit, { fallback: 5, max: MAX_RECALL_LIMIT, clamp: true });

  const { memories, search } = await memoryQueryService.retrieveRelevantMemories({
    message,
    userHandle: user,
    category,
    limit,
    scopes
  });

  const formattedContext = memoryQueryService.formatMemoriesForPrompt(memories);

  res.json({
    success: true,
    count: memories.length,
    memories,
    search,
    context: formattedContext
  });
});

// GET /api/memories/scopes - Scopes in use, with how many memories each holds
router.get('/scopes', async (req, res) => {
  res.json({ success: true, scopes: await memoryService.listScopes() });
});

// /api/memories/hygiene/* - Duplicates, merge, missing sources and backfill (see memory-hygiene.js)
router.use('/hygiene', createHygieneRouter());

// /api/memories/inbox/* - Proposed memories waiting for review (see memory-inbox.js)
router.use('/inbox', createInboxRouter());

// Entities, timelines, the model's graph proposals, reasoning and links between memories (see memory-graph.js).
// Before /:id, so /entities and the others are not taken for memory ids.
router.use('/', createMemoryGraphRouter());

// GET /api/memories/:id - Get single memory
router.get('/:id', async (req, res) => {
  const { id } = req.params;

  const memory = await memoryService.getMemory(id);

  if (!memory) {
    return res.status(404).json({ success: false, error: `Memory ${id} not found` });
  }

  res.json({
    success: true,
    memory: withoutEmbedding(memory)
  });
});

// GET /api/memories/:id/related - Find related memories
router.get('/:id/related', async (req, res) => {
  const { id } = req.params;
  const limit = parseLimit(req.query.limit, { fallback: 5, max: MAX_RECALL_LIMIT, clamp: true });

  const related = await memoryService.getRelatedMemories(id, limit);

  res.json({
    success: true,
    memoryId: id,
    count: related.length,
    related: withoutEmbeddings(related)
  });
});

// POST /api/memories - Create memory (scope: shared by default; a bad scope is 400)
router.post('/', async (req, res) => {

  const memory = await memoryService.createMemory(req.body || {});

  res.status(201).json({
    success: true,
    memory: withoutEmbedding(memory)
  });
});

// PUT /api/memories/:id - Update memory (including its scope; a bad scope is 400)
router.put('/:id', async (req, res) => {
  const { id } = req.params;

  const result = await memoryService.updateMemory(id, req.body || {});

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json({ ...result, memory: withoutEmbedding(result.memory) });
});

// DELETE /api/memories/:id - Delete memory
router.delete('/:id', async (req, res) => {
  const { id } = req.params;

  const result = await memoryService.deleteMemory(id);

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
});

// POST /api/memories/:id/access - Track memory access
router.post('/:id/access', async (req, res) => {
  const { id } = req.params;

  await memoryService.recordAccess(id);

  res.json({ success: true });
});

// ============ Maintenance Routes ============

// GET /api/memories/maintenance/all - Get maintenance data
router.get('/maintenance/all', async (req, res) => {

  const { untagged, noSource, ...data } = await memoryService.getMaintenanceData();

  res.json({
    success: true,
    ...data,
    untagged: withoutEmbeddings(untagged),
    noSource: withoutEmbeddings(noSource)
  });
});

// POST /api/memories/maintenance/bulk-delete - Bulk delete memories
router.post('/maintenance/bulk-delete', async (req, res) => {
  const { ids } = req.body;

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, error: 'ids array required' });
  }

  const result = await memoryService.bulkDeleteMemories(ids);

  res.json(result);
});

// POST /api/memories/maintenance/smart-connect - Create connections between memories
router.post('/maintenance/smart-connect', async (req, res) => {
  const { ids } = req.body;

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, error: 'ids array required' });
  }

  const result = await memoryService.smartConnect(ids);

  res.json(result);
});

// POST /api/memories/maintenance/auto-fix/preview - Preview auto-fix suggestions
router.post('/maintenance/auto-fix/preview', async (req, res) => {

  const result = await memoryService.previewAutoFixes();

  res.json(result);
});

// POST /api/memories/maintenance/auto-fix/apply - Apply auto-fix suggestions
router.post('/maintenance/auto-fix/apply', async (req, res) => {
  const { fixes } = req.body;

  if (!fixes || !Array.isArray(fixes)) {
    return res.status(400).json({ success: false, error: 'fixes array required' });
  }

  const result = await memoryService.applyAutoFixes(fixes);

  res.json(result);
});

// ============================================================================
// Embedding Status (Ollama)
// ============================================================================

// GET /api/memories/embedding/status - Get embedding service status
router.get('/embedding/status', async (req, res) => {

  const embeddingService = getEmbeddingService();
  const status = await embeddingService.getFullStatus();

  // Test actual API connection
  const connectionTest = await embeddingService.testConnection().catch(err => ({
    connected: false,
    error: err.message
  }));

  res.json({
    success: true,
    ...status,
    api: connectionTest
  });
});

// GET /api/memories/embedding/models - List available embedding models
router.get('/embedding/models', async (req, res) => {

  const embeddingService = getEmbeddingService();
  const models = await embeddingService.getAvailableModels();

  res.json({
    success: true,
    ...models
  });
});

// PUT /api/memories/embedding/provider - Switch embedding provider
router.put('/embedding/provider', async (req, res) => {
  const { provider } = req.body;

  if (provider !== 'ollama') {
    return res.status(400).json({
      success: false,
      error: 'Invalid provider. Only "ollama" is supported'
    });
  }

  const embeddingService = getEmbeddingService();

  embeddingService.setProvider(provider);

  const available = await embeddingService.isAvailable();

  res.json({
    success: true,
    provider: embeddingService.activeProvider,
    available,
    message: available
      ? `Switched to ${embeddingService.activeProvider}`
      : `Switched to ${embeddingService.activeProvider} but service not available`
  });
});

module.exports = router;
