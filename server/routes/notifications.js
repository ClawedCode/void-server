// Notification center API (owner only; owner-gate covers /api/* and the router checks again).
//   GET    /api/notifications             { items, total, counts, limit, offset, hasMore }
//          ?unread=true|false  ?priority=low|normal|high|critical  ?limit=1-200 (50)  ?offset=0..
//   POST   /api/notifications/:id/read     mark one read
//   POST   /api/notifications/read-all     mark every item read
//   POST   /api/notifications/:id/dismiss  hide one (it counts as read)
//   DELETE /api/notifications             remove every read item
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute, HttpError } = require('../lib/http-error')
const { parsePage, pageResult } = require('../lib/pagination')
const { getNotifications, PRIORITIES, MAX_LIST_LIMIT } = require('../services/notifications')

const BOOLEAN = { true: true, 1: true, false: false, 0: false }

// Query value as a single string (a repeated parameter is refused), or undefined when absent.
const single = (query, name) => {
  const value = query[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be given once`)
  return value
}

const parseListQuery = (query) => {
  const unread = single(query, 'unread')
  const priority = single(query, 'priority')
  if (unread !== undefined && !Object.hasOwn(BOOLEAN, unread)) throw new HttpError(400, 'unread must be true or false')
  if (priority !== undefined && !PRIORITIES.includes(priority)) throw new HttpError(400, `priority must be one of ${PRIORITIES.join(', ')}`)
  return {
    unread: unread === undefined ? undefined : BOOLEAN[unread],
    priority,
    ...parsePage(query, { defaultLimit: 50, maxLimit: MAX_LIST_LIMIT })
  }
}

const createNotificationRoutes = ({ notifications = getNotifications() } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/', asyncRoute(async (req, res) => {
    const query = parseListQuery(req.query)
    const { counts, ...page } = await notifications.list(query)
    res.json({ success: true, ...pageResult(page, query), counts })
  }))

  router.post('/read-all', asyncRoute(async (req, res) => {
    const updated = await notifications.markAllRead()
    res.json({ success: true, updated, counts: await notifications.counts() })
  }))

  router.post('/:id/read', asyncRoute(async (req, res) => {
    const item = await notifications.markRead(req.params.id)
    res.json({ success: true, item, counts: await notifications.counts() })
  }))

  router.post('/:id/dismiss', asyncRoute(async (req, res) => {
    const item = await notifications.dismiss(req.params.id)
    res.json({ success: true, item, counts: await notifications.counts() })
  }))

  router.delete('/', asyncRoute(async (req, res) => {
    const removed = await notifications.clearRead()
    res.json({ success: true, removed, counts: await notifications.counts() })
  }))

  // HttpError status (400/404) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/notifications${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'Notification request failed' : err.message })
  })

  return router
}

module.exports = { createNotificationRoutes }
