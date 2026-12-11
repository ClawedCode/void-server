// Output policy API (owner only; owner-gate covers /api/* and the router checks again). See docs/AI-SAFETY.md.
//   GET  /api/policy/rules        { rules, surfaces, actions }
//   PUT  /api/policy/rules        { rules } replaces the whole list (validated; audited as policy.rules.update)
//   POST /api/policy/test         { text, surface? } -> { matches (with spans), violations }; nothing is logged
//   GET  /api/policy/stats        violation counts by rule, surface and action over 24h, 7d and 30d
//   GET  /api/policy/violations   ?limit= recent violations, newest first (codes, hashes and lengths only)
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute, HttpError } = require('../lib/http-error')
const { parseLimit } = require('../lib/pagination')
const { getPolicyService, SURFACES, ACTIONS, MAX_RECENT } = require('../services/policy-service')
const defaultAudit = require('../services/audit-log')

const MAX_TEST_TEXT = 20000

// Which rule ids were added, removed or edited; never patterns or names.
const ruleChanges = (before, after) => {
  const old = new Map(before.map(r => [r.id, JSON.stringify(r)]))
  const ids = new Set(after.map(r => r.id))
  return {
    added: after.filter(r => !old.has(r.id)).map(r => r.id),
    removed: before.filter(r => !ids.has(r.id)).map(r => r.id),
    changed: after.filter(r => old.has(r.id) && old.get(r.id) !== JSON.stringify(r)).map(r => r.id),
    total: after.length,
    enabled: after.filter(r => r.enabled).length
  }
}

const createPolicyRoutes = ({ policy = getPolicyService(), audit = defaultAudit } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/rules', (req, res) => {
    res.json({ success: true, rules: policy.listRules(), surfaces: SURFACES, actions: ACTIONS })
  })

  router.put('/rules', asyncRoute(async (req, res) => {
    const before = policy.listRules()
    const rules = await policy.saveRules(req.body?.rules)
    audit.record(req, 'policy.rules.update', null, ruleChanges(before, rules))
    console.log(`✏️ Output policy rules saved: ${rules.length} (${rules.filter(r => r.enabled).length} enabled)`)
    res.json({ success: true, rules })
  }))

  router.post('/test', (req, res) => {
    const { text, surface } = req.body || {}
    if (typeof text !== 'string' || text.length > MAX_TEST_TEXT) throw new HttpError(400, `text must be a string of at most ${MAX_TEST_TEXT} characters`)
    if (surface !== undefined && !SURFACES.includes(surface)) throw new HttpError(400, `surface must be one of ${SURFACES.join(', ')}`)
    res.json({ success: true, ...policy.testText(text, { surface }) })
  })

  router.get('/stats', asyncRoute(async (req, res) => {
    res.json({ success: true, ...(await policy.stats()) })
  }))

  router.get('/violations', asyncRoute(async (req, res) => {
    const limit = parseLimit(req.query.limit, { fallback: 50, max: MAX_RECENT })
    res.json({ success: true, violations: await policy.recent({ limit }) })
  }))

  // HttpError status (400) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/policy${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'Policy request failed' : err.message })
  })

  return router
}

module.exports = { createPolicyRoutes }
