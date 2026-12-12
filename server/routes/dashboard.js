// Dashboard layout API (owner only; owner-gate covers /api/* and the router checks again). See docs/DATA.md.
//   GET    /api/dashboard/layout   { layout } - { widgets: [{ key, size, hidden }], updatedAt }, or null (default)
//   PUT    /api/dashboard/layout   { widgets } replaces the layout (validated; body at most 16 KB)
//   DELETE /api/dashboard/layout   back to the default layout
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute } = require('../lib/http-error')
const { getDashboardLayoutStore } = require('../services/dashboard-layout')

const createDashboardRoutes = ({ store = getDashboardLayoutStore() } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/layout', asyncRoute(async (req, res) => {
    res.json({ success: true, layout: await store.get() })
  }))

  router.put('/layout', asyncRoute(async (req, res) => {
    const layout = await store.save(req.body)
    console.log(`🧩 Dashboard layout saved: ${layout.widgets.length} widgets (${layout.widgets.filter(w => w.hidden).length} hidden)`)
    res.json({ success: true, layout })
  }))

  router.delete('/layout', asyncRoute(async (req, res) => {
    await store.reset()
    console.log('🧩 Dashboard layout reset to the default')
    res.json({ success: true, layout: null })
  }))

  return router
}

module.exports = { createDashboardRoutes }
