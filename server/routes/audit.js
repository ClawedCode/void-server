// GET /api/audit?month=YYYY-MM&limit=&before=&action= : operator audit log, newest first (owner only).
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { verboseErrorHandler } = require('../middleware/error-handler')
const defaultAudit = require('../services/audit-log')
const { parseLimit } = require('../lib/pagination')

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
const ACTION_PREFIX = /^[a-z0-9._-]{0,64}$/
const INTEGER = /^\d{1,9}$/

const createAuditRoutes = ({ audit = defaultAudit } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/', async (req, res) => {
    const { month, before, action = '' } = req.query
    const bad = (error) => res.status(400).json({ success: false, error })
    if (month !== undefined && !MONTH.test(String(month))) return bad('month must be YYYY-MM')
    // A limit above the cap means the cap
    const limit = parseLimit(req.query.limit, { fallback: defaultAudit.DEFAULT_LIMIT, max: defaultAudit.MAX_LIMIT, clamp: true })
    if (before !== undefined && !INTEGER.test(String(before))) return bad('before must be a non-negative integer')
    if (!ACTION_PREFIX.test(String(action))) return bad('action must be an action prefix such as "wallet."')

    const page = await audit.list({
      ...(month !== undefined && { month: String(month) }),
      limit,
      ...(before !== undefined && { before: Number(before) }),
      action: String(action)
    })
    res.json({ success: true, ...page, months: await audit.months() })
  })

  router.use(verboseErrorHandler) // the audit log viewer shows why loading failed

  return router
}

module.exports = createAuditRoutes()
module.exports.createAuditRoutes = createAuditRoutes
