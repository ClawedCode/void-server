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
const { asyncRoute } = require('../lib/http-error');
const { createHygieneRouter } = require('./memory-hygiene');
const { createInboxRouter } = require('./memory-inbox');
const { parseScopeList } = require('../services/memory-scope');

// GET /api/memories - List all memories with stats
router.get('/', async (req, res) => {
  // limit=0 means no limit (fetch all), undefined defaults to 100
  const limitParam = req.query.limit;
  const parsedLimit = limitParam !== undefined ? parseInt(limitParam, 10) : 100;
  const limit = isNaN(parsedLimit) ? 100 : Math.max(0, Math.min(parsedLimit, 10000));

  // Sort parameters: sort=timestamp|importance|relevance|interactions, order=DESC|ASC
  const allowedSorts = ['timestamp', 'importance', 'relevance', 'interactions'];
  const sort = allowedSorts.includes(req.query.sort) ? req.query.sort : 'timestamp';
  const order = req.query.order === 'ASC' ? 'ASC' : 'DESC';

  console.log(`📋 GET /api/memories (limit=${limit}, sort=${sort}, order=${order})`);

  const data = await memoryService.getAllMemories(limit, sort, order);

  res.json({
    success: true,
    ...data
  });
});

const MAX_QUERY_LENGTH = 2000;
const MAX_SEARCH_LIMIT = 100;

// GET /api/memories/search?q=&limit=&scopes= - Hybrid search (vector + full-text, rank-fused) with provenance.
// Returns shared memories plus those in the comma-separated scopes (e.g. scopes=space:work,person:ana).
router.get('/search', asyncRoute(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  console.log(`🔍 GET /api/memories/search q=${q.slice(0, 80)}`);

  if (!q) {
    return res.status(400).json({ success: false, error: 'Query parameter "q" required' });
  }
  if (q.length > MAX_QUERY_LENGTH) {
    return res.status(400).json({ success: false, error: `Query must be at most ${MAX_QUERY_LENGTH} characters` });
  }
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
    return res.status(400).json({ success: false, error: `limit must be an integer from 1 to ${MAX_SEARCH_LIMIT}` });
  }
  const scopes = parseScopeList(req.query.scopes);

  const { memories, search } = await memoryService.searchMemoriesWithProvenance(q, { limit, scopes });

  res.json({
    success: true,
    query: q,
    count: memories.length,
    memories,
    search
  });
}));

// GET /api/memories/filter - Advanced filtering
router.get('/filter', async (req, res) => {
  console.log(`🔍 GET /api/memories/filter`);

  const filters = {
    category: req.query.category,
    stage: req.query.stage ? parseInt(req.query.stage) : undefined,
    tags: req.query.tags ? req.query.tags.split(',') : undefined,
    minImportance: req.query.minImportance ? parseFloat(req.query.minImportance) : undefined
  };

  // Remove undefined values
  Object.keys(filters).forEach(key => filters[key] === undefined && delete filters[key]);

  let results;

  if (filters.category) {
    results = await memoryService.getMemoriesByCategory(filters.category, 50);
  } else if (filters.tags) {
    results = await memoryService.getMemoriesByKeywords(filters.tags, 50);
  } else {
    const data = await memoryService.getAllMemories(100);
    results = data.memories;
  }

  // Apply additional filters
  if (filters.stage) {
    results = results.filter(m => m.stage === filters.stage);
  }
  if (filters.minImportance) {
    results = results.filter(m => m.importance >= filters.minImportance);
  }

  res.json({
    success: true,
    filters,
    count: results.length,
    memories: results
  });
});

// GET /api/memories/stats - Statistics
router.get('/stats', async (req, res) => {
  console.log(`📊 GET /api/memories/stats`);

  const stats = await memoryService.getStatistics();

  res.json({
    success: true,
    ...stats
  });
});

// GET /api/memories/graph - Graph data for visualization
router.get('/graph', async (req, res) => {
  console.log(`📊 GET /api/memories/graph`);

  const graphData = await memoryService.getGraphData();

  console.log(`✅ Graph data: ${graphData.nodes.length} nodes, ${graphData.edges.length} edges`);

  res.json({
    success: true,
    ...graphData
  });
});

// GET /api/memories/status - Neo4j connection status
router.get('/status', async (req, res) => {
  console.log(`📊 GET /api/memories/status`);

  const neo4jStatus = await memoryService.getNeo4jStatus();

  res.json({
    success: true,
    neo4j: neo4jStatus
  });
});

// GET /api/memories/config - Get Neo4j configuration
router.get('/config', (req, res) => {
  console.log(`⚙️ GET /api/memories/config`);

  const neo4j = getNeo4jService();
  const config = neo4j.getConfig();

  res.json({
    success: true,
    config
  });
});

// PUT /api/memories/config - Update Neo4j configuration
router.put('/config', async (req, res) => {
  console.log(`⚙️ PUT /api/memories/config`);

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
  console.log(`🧠 POST /api/memories/toggle enabled=${enabled}`);

  const neo4j = getNeo4jService();
  const newState = neo4j.setMemoryEnabled(enabled);

  res.json({
    success: true,
    memoryEnabled: newState,
    message: `Memory system ${newState ? 'enabled' : 'disabled'}`
  });
});

// GET /api/memories/context - Get relevant memories for chat context (shared plus ?scopes=)
router.get('/context', asyncRoute(async (req, res) => {
  const { message, user, category, limit } = req.query;
  console.log(`🧠 GET /api/memories/context message="${(message || '').substring(0, 50)}..."`);
  const scopes = parseScopeList(req.query.scopes);

  const { memories, search } = await memoryQueryService.retrieveRelevantMemories({
    message,
    userHandle: user,
    category,
    limit: parseInt(limit) || 5,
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
}));

// GET /api/memories/scopes - Scopes in use, with how many memories each holds
router.get('/scopes', asyncRoute(async (req, res) => {
  console.log(`📋 GET /api/memories/scopes`);
  res.json({ success: true, scopes: await memoryService.listScopes() });
}));

// /api/memories/hygiene/* - Duplicates, merge, missing sources and backfill (see memory-hygiene.js)
router.use('/hygiene', createHygieneRouter());

// /api/memories/inbox/* - Proposed memories waiting for review (see memory-inbox.js)
router.use('/inbox', createInboxRouter());

// GET /api/memories/:id - Get single memory
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  console.log(`📋 GET /api/memories/${id}`);

  const memory = await memoryService.getMemory(id);

  if (!memory) {
    return res.status(404).json({ success: false, error: `Memory ${id} not found` });
  }

  res.json({
    success: true,
    memory
  });
});

// GET /api/memories/:id/related - Find related memories
router.get('/:id/related', async (req, res) => {
  const { id } = req.params;
  const limit = parseInt(req.query.limit) || 5;
  console.log(`🔗 GET /api/memories/${id}/related limit=${limit}`);

  const related = await memoryService.getRelatedMemories(id, limit);

  res.json({
    success: true,
    memoryId: id,
    count: related.length,
    related
  });
});

// POST /api/memories - Create memory (scope: shared by default; a bad scope is 400)
router.post('/', asyncRoute(async (req, res) => {
  console.log(`➕ POST /api/memories`);

  const memory = await memoryService.createMemory(req.body || {});

  res.status(201).json({
    success: true,
    memory
  });
}));

// PUT /api/memories/:id - Update memory (including its scope; a bad scope is 400)
router.put('/:id', asyncRoute(async (req, res) => {
  const { id } = req.params;
  console.log(`✏️ PUT /api/memories/${id}`);

  const result = await memoryService.updateMemory(id, req.body || {});

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

// DELETE /api/memories/:id - Delete memory
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  console.log(`🗑️ DELETE /api/memories/${id}`);

  const result = await memoryService.deleteMemory(id);

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
});

// POST /api/memories/:id/access - Track memory access
router.post('/:id/access', async (req, res) => {
  const { id } = req.params;
  console.log(`👁️ POST /api/memories/${id}/access`);

  await memoryService.recordAccess(id);

  res.json({ success: true });
});

// POST /api/memories/sync - Sync file backup to Neo4j
router.post('/sync', async (req, res) => {
  console.log(`🔄 POST /api/memories/sync`);

  const result = await memoryService.syncToNeo4j();

  res.json(result);
});

// ============ Maintenance Routes ============

// GET /api/memories/maintenance/all - Get maintenance data
router.get('/maintenance/all', async (req, res) => {
  console.log(`🔧 GET /api/memories/maintenance/all`);

  const data = await memoryService.getMaintenanceData();

  res.json({
    success: true,
    ...data
  });
});

// POST /api/memories/maintenance/bulk-delete - Bulk delete memories
router.post('/maintenance/bulk-delete', async (req, res) => {
  const { ids } = req.body;
  console.log(`🗑️ POST /api/memories/maintenance/bulk-delete ids=${ids?.length}`);

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, error: 'ids array required' });
  }

  const result = await memoryService.bulkDeleteMemories(ids);

  res.json(result);
});

// POST /api/memories/maintenance/smart-connect - Create connections between memories
router.post('/maintenance/smart-connect', async (req, res) => {
  const { ids } = req.body;
  console.log(`🔗 POST /api/memories/maintenance/smart-connect ids=${ids?.length}`);

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, error: 'ids array required' });
  }

  const result = await memoryService.smartConnect(ids);

  res.json(result);
});

// POST /api/memories/maintenance/auto-fix/preview - Preview auto-fix suggestions
router.post('/maintenance/auto-fix/preview', async (req, res) => {
  console.log(`🔮 POST /api/memories/maintenance/auto-fix/preview`);

  const result = await memoryService.previewAutoFixes();

  res.json(result);
});

// POST /api/memories/maintenance/auto-fix/apply - Apply auto-fix suggestions
router.post('/maintenance/auto-fix/apply', async (req, res) => {
  const { fixes } = req.body;
  console.log(`✨ POST /api/memories/maintenance/auto-fix/apply fixes=${fixes?.length}`);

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
  console.log(`📊 GET /api/memories/embedding/status`);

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
  console.log(`📊 GET /api/memories/embedding/models`);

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
  console.log(`🔄 PUT /api/memories/embedding/provider provider=${provider}`);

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
