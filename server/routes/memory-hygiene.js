/**
 * Memory hygiene routes, mounted at /api/memories/hygiene (owner-only like all of /api)
 *
 * GET  /duplicates?threshold=   near-duplicate groups (cosine threshold 0.5-1, default 0.95)
 * POST /merge                   { survivorId, duplicateIds } merge into the survivor
 * GET  /missing-source?limit=   memories with no source
 * POST /backfill-source         { ids, source } set a source label on those still missing one
 * GET  /index-status            vector/full-text index state and any re-embedding needed
 */

const express = require('express')
const { HttpError, asyncRoute } = require('../lib/http-error')
const { parseLimit } = require('../lib/pagination')
const {
  getMemoryHygiene,
  parseThreshold,
  validateMerge,
  validateBackfill
} = require('../services/memory-hygiene')
const { getNeo4jService } = require('../services/neo4j-service')
const { getMemoryIndexes } = require('../services/memory-indexes')
const audit = require('../services/audit-log')

const MAX_MISSING_SOURCE = 1000

// Dependencies are injectable for tests; the shared services are only looked up on first request.
function createHygieneRouter({
  hygiene,
  isAvailable = () => getNeo4jService().isAvailable(),
  indexStatus = () => getMemoryIndexes().status(),
  audit: auditLog = audit
} = {}) {
  const router = express.Router()
  const service = () => hygiene || getMemoryHygiene()

  // Cached index state; answers even while Neo4j is down (checked: false until indexes were checked)
  router.get('/index-status', (req, res) => {
    res.json({ success: true, indexes: indexStatus() })
  })

  router.use(asyncRoute(async (req, res, next) => {
    if (!await isAvailable()) throw new HttpError(503, 'Neo4j is not connected: memory hygiene needs the graph database')
    next()
  }))

  router.get('/duplicates', asyncRoute(async (req, res) => {
    const threshold = parseThreshold(req.query.threshold)
    console.log(`🧹 GET /api/memories/hygiene/duplicates threshold=${threshold}`)
    const result = await service().findDuplicates({ threshold })
    console.log(`✅ ${result.groups.length} duplicate groups (${result.method})`)
    res.json({ success: true, ...result })
  }))

  router.post('/merge', asyncRoute(async (req, res) => {
    const { survivorId, duplicateIds } = validateMerge(req.body)
    console.log(`🧹 POST /api/memories/hygiene/merge survivor=${survivorId} duplicates=${duplicateIds.length}`)
    const result = await service().mergeMemories({ survivorId, duplicateIds })
    auditLog.record(req, 'memory.merge', survivorId, { merged: duplicateIds, movedRelationships: result.movedRelationships })
    res.json({ success: true, ...result })
  }))

  router.get('/missing-source', asyncRoute(async (req, res) => {
    const limit = parseLimit(req.query.limit, { fallback: 200, max: MAX_MISSING_SOURCE })
    console.log(`📋 GET /api/memories/hygiene/missing-source limit=${limit}`)
    const result = await service().findMissingSource({ limit })
    res.json({ success: true, ...result })
  }))

  router.post('/backfill-source', asyncRoute(async (req, res) => {
    const { ids, source } = validateBackfill(req.body)
    console.log(`✏️ POST /api/memories/hygiene/backfill-source source=${source} ids=${ids.length}`)
    const result = await service().backfillSource({ ids, source })
    auditLog.record(req, 'memory.source.backfill', null, { source, updated: result.updated.length })
    res.json({ success: true, ...result })
  }))

  return router
}

module.exports = { createHygieneRouter }
