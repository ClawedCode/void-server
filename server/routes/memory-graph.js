/**
 * Memory graph routes for the Visualization tab, mounted at /api/memories/graph (owner-only like all of /api).
 * Every route answers 503 while Neo4j is offline; none returns an embedding or a memory's whole text.
 *
 * GET  /?limit=                          the newest memories (default 2000, at most 5000), their users and edges
 * GET  /timeline?bucket=&from=&to=       memories created per bucket and category, plus record and merge events
 * GET  /clusters?k=&limit=               topic clusters over the embeddings of the newest memories (k 2-24 or auto)
 * GET  /path?from=&to=&maxDepth=         shortest RELATES_TO/MENTIONS path between two memories (depth 1-8)
 */

const express = require('express')
const { parseLimit } = require('../lib/pagination')
const memoryService = require('../services/memory-service')
const {
  getMemoryGraphViews,
  parseTimelineQuery,
  parseClusterQuery,
  parsePathQuery
} = require('../services/memory-graph-views')

// Dependencies are injectable for tests; the shared services are only looked up on first request.
function createGraphRouter({ graph = memoryService.getGraphData, views } = {}) {
  const router = express.Router()
  const service = () => views || getMemoryGraphViews()

  router.get('/', async (req, res) => {
    const limit = parseLimit(req.query.limit, { fallback: memoryService.DEFAULT_GRAPH_MEMORIES, max: memoryService.MAX_GRAPH_MEMORIES })
    const data = await graph({ limit })
    console.log(`✅ Graph data: ${data.nodes.length} nodes, ${data.edges.length} edges${data.truncated ? ` (newest ${data.limit} memories)` : ''}`)
    res.json({ success: true, ...data })
  })

  router.get('/timeline', async (req, res) => {
    const options = parseTimelineQuery(req.query)
    res.json({ success: true, ...(await service().timeline(options)) })
  })

  router.get('/clusters', async (req, res) => {
    const options = parseClusterQuery(req.query)
    const started = Date.now()
    const result = await service().clusters(options)
    console.log(`🧭 Topic clusters: ${result.k} over ${result.clustered} memories in ${Date.now() - started} ms`)
    res.json({ success: true, ...result })
  })

  router.get('/path', async (req, res) => {
    const options = parsePathQuery(req.query)
    res.json({ success: true, ...(await service().path(options)) })
  })

  return router
}

module.exports = { createGraphRouter }
