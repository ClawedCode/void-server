/**
 * Memory graph reasoning routes, mounted at /api/memories (owner-only like all of /api; ADR 0021)
 *
 * GET    /entities                    entities with their mention counts
 * POST   /entities                    { name, kind?, aliases? } create; links every memory that names it
 * GET    /entities/:id                the entity and its memories in the order recorded (its timeline)
 * PUT    /entities/:id                { name?, kind?, aliases? } rename or re-alias; links new matches
 * DELETE /entities/:id                delete the entity and its links (no memory changes)
 * POST   /entities/:id/link           { memoryId } link a memory by hand (also undoes an unlink)
 * POST   /entities/:id/unlink         { memoryId } mark the link revoked (kept, never made again by matching)
 * GET    /timeline?q=&scopes=         when a topic was learned: matching memories in the order recorded
 * GET    /review                      the local model's pending proposals (entities, relations, contradictions)
 * POST   /review/:id/approve          entity: { name?, kind?, aliases? }; contradiction: { resolution, newerId?, note? }
 * POST   /review/:id/dismiss          drop a proposal (the pair or name is not proposed again)
 * GET    /reasoning                   settings, the local model in use, the analysis queue and the scan job
 * PUT    /reasoning/settings          { analyzeChat?, preset?, tier? }
 * POST   /reasoning/analyze/:id       queue one memory for analysis (202)
 * POST   /reasoning/scan              { limit? } scan the graph for contradictions (202; 409 while running)
 * POST   /reasoning/scan/cancel       stop the scan after its current group
 * GET    /:id/links                   a memory's supersessions, contradictions, typed relations and entities
 * POST   /:id/supersede               { olderId, note? } this memory supersedes an older one (both kept)
 * POST   /:id/contradicts             { otherId, note? } record that the two disagree and both stand
 * POST   /links/revoke                { type, fromId, toId } mark a link revoked (kept, ignored from then on)
 *
 * Changes are audited with ids, kinds and counts only, never memory text, entity names or notes.
 */

const express = require('express')
const { HttpError } = require('../lib/http-error')
const { parseLimit } = require('../lib/pagination')
const { parseScopeList } = require('../services/memory-scope')
const { getMemoryEntities, isEntityId } = require('../services/memory-entities')
const { getMemoryLinks, isMemoryId } = require('../services/memory-links')
const { getMemoryTimeline } = require('../services/memory-timeline')
const { getGraphReview, isReviewId } = require('../services/memory-graph-review')
const { getMemoryReasoning, updateReasoningSettings, listLocalPresets } = require('../services/memory-reasoning')
const { getNeo4jService } = require('../services/neo4j-service')
const audit = require('../services/audit-log')

const MAX_QUERY = 2000

const memoryIdOf = (value, field) => {
  if (!isMemoryId(value)) throw new HttpError(400, `${field} must be a memory id`)
  return value
}
const entityIdOf = (req) => {
  if (!isEntityId(req.params.id)) throw new HttpError(400, 'id must be an entity id (ent_ followed by 12 hex digits)')
  return req.params.id
}
const reviewIdOf = (req) => {
  if (!isReviewId(req.params.id)) throw new HttpError(400, 'id must be a review id (review_ followed by 16 hex digits)')
  return req.params.id
}

function createMemoryGraphRouter({
  entities = () => getMemoryEntities(),
  links = () => getMemoryLinks(),
  timeline = () => getMemoryTimeline(),
  review = () => getGraphReview(),
  reasoning = () => getMemoryReasoning(),
  localPresets = listLocalPresets,
  saveSettings = updateReasoningSettings,
  isAvailable = () => getNeo4jService().isAvailable(),
  audit: auditLog = audit
} = {}) {
  const router = express.Router()

  const requireGraph = async () => {
    if (!await isAvailable()) throw new HttpError(503, 'Neo4j is not connected: this needs the graph database')
  }

  // ---------- entities ----------

  router.get('/entities', async (req, res) => {
    res.json({ success: true, entities: await entities().list() })
  })

  router.post('/entities', async (req, res) => {
    const result = await entities().create(req.body || {})
    auditLog.record(req, 'memory.entity.create', result.entity.id, { kind: result.entity.kind, linked: result.linked })
    res.status(201).json({ success: true, ...result })
  })

  router.get('/entities/:id', async (req, res) => {
    res.json({ success: true, ...await timeline().entity(entityIdOf(req)) })
  })

  router.put('/entities/:id', async (req, res) => {
    const id = entityIdOf(req)
    const result = await entities().update(id, req.body || {})
    auditLog.record(req, 'memory.entity.update', id, { fields: Object.keys(req.body || {}), linked: result.linked })
    res.json({ success: true, ...result })
  })

  router.delete('/entities/:id', async (req, res) => {
    const id = entityIdOf(req)
    const result = await entities().remove(id)
    auditLog.record(req, 'memory.entity.delete', id, { links: result.links })
    res.json({ success: true, ...result })
  })

  router.post('/entities/:id/link', async (req, res) => {
    const id = entityIdOf(req)
    const memoryId = memoryIdOf(req.body?.memoryId, 'memoryId')
    const result = await entities().ownerLink(id, memoryId)
    auditLog.record(req, 'memory.entity.link', id, { memoryId })
    res.json({ success: true, ...result })
  })

  router.post('/entities/:id/unlink', async (req, res) => {
    const id = entityIdOf(req)
    const memoryId = memoryIdOf(req.body?.memoryId, 'memoryId')
    const result = await entities().unlink(id, memoryId)
    auditLog.record(req, 'memory.entity.unlink', id, { memoryId })
    res.json({ success: true, ...result })
  })

  // ---------- timeline ----------

  router.get('/timeline', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    if (!q) throw new HttpError(400, 'Query parameter "q" required')
    if (q.length > MAX_QUERY) throw new HttpError(400, `Query must be at most ${MAX_QUERY} characters`)
    const scopes = parseScopeList(req.query.scopes)
    const limit = parseLimit(req.query.limit, { fallback: 30, max: 30, clamp: true })
    await requireGraph()
    res.json({ success: true, ...await timeline().topic(q, { scopes, limit }) })
  })

  // ---------- review ----------

  router.get('/review', async (req, res) => {
    res.json({ success: true, ...await review().list() })
  })

  router.post('/review/:id/approve', async (req, res) => {
    const id = reviewIdOf(req)
    const result = await review().approve(id, req.body || {})
    auditLog.record(req, 'memory.review.approve', id, { kind: result.kind, ...(result.resolution && { resolution: result.resolution }) })
    res.json({ success: true, ...result })
  })

  router.post('/review/:id/dismiss', async (req, res) => {
    const id = reviewIdOf(req)
    const result = await review().dismiss(id)
    auditLog.record(req, 'memory.review.dismiss', id, { kind: result.kind })
    res.json({ success: true, ...result })
  })

  // ---------- reasoning ----------

  router.get('/reasoning', async (req, res) => {
    res.json({ success: true, ...await reasoning().status(), presets: localPresets() })
  })

  router.put('/reasoning/settings', async (req, res) => {
    const settings = saveSettings(req.body)
    auditLog.record(req, 'memory.reasoning.settings', null, { fields: Object.keys(req.body || {}) })
    res.json({ success: true, settings })
  })

  router.post('/reasoning/analyze/:id', async (req, res) => {
    const memoryId = memoryIdOf(req.params.id, 'id')
    await requireGraph()
    const result = await reasoning().analyze(memoryId)
    auditLog.record(req, 'memory.reasoning.analyze', memoryId, {})
    res.status(202).json({ success: true, ...result })
  })

  router.post('/reasoning/scan', async (req, res) => {
    const limit = req.body?.limit === undefined ? undefined : req.body.limit
    const scan = await reasoning().startScan(limit === undefined ? {} : { limit })
    auditLog.record(req, 'memory.reasoning.scan', null, { total: scan.total })
    res.status(202).json({ success: true, scan })
  })

  router.post('/reasoning/scan/cancel', (req, res) => {
    res.json({ success: true, scan: reasoning().cancelScan() })
  })

  // ---------- links between memories ----------

  router.post('/links/revoke', async (req, res) => {
    const { type } = req.body || {}
    const fromId = memoryIdOf(req.body?.fromId, 'fromId')
    const toId = memoryIdOf(req.body?.toId, 'toId')
    const result = await links().revoke({ type, fromId, toId })
    auditLog.record(req, 'memory.link.revoke', fromId, { type, toId })
    res.json({ success: true, ...result })
  })

  router.get('/:id/links', async (req, res) => {
    const id = memoryIdOf(req.params.id, 'id')
    await requireGraph()
    const [memoryLinks, memoryEntities] = await Promise.all([links().linksOf(id), entities().ofMemory(id)])
    res.json({ success: true, memoryId: id, links: memoryLinks, entities: memoryEntities })
  })

  router.post('/:id/supersede', async (req, res) => {
    const newerId = memoryIdOf(req.params.id, 'id')
    const olderId = memoryIdOf(req.body?.olderId, 'olderId')
    const result = await links().supersede({ newerId, olderId, note: req.body?.note, by: 'owner' })
    auditLog.record(req, 'memory.link.supersede', newerId, { olderId })
    res.json({ success: true, ...result })
  })

  router.post('/:id/contradicts', async (req, res) => {
    const aId = memoryIdOf(req.params.id, 'id')
    const bId = memoryIdOf(req.body?.otherId, 'otherId')
    const result = await links().contradict({ aId, bId, note: req.body?.note, by: 'owner' })
    auditLog.record(req, 'memory.link.contradict', aId, { otherId: bId })
    res.json({ success: true, ...result })
  })

  return router
}

module.exports = { createMemoryGraphRouter }
