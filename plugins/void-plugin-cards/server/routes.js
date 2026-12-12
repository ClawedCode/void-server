// Owner-only API under /api/cards. Rendering and deleting are audited (plugin.cards.render.create|delete)
// with the render id, template, theme, size, PNG size and tool call count, never the card text.
const { describeTemplates, describeSizes, THEMES, SIZES } = require('./templates')

const PREVIEWS_PER_MINUTE = 120
const RENDERS_PER_MINUTE = 20

function createRouter ({ express, build, store, render, tools, lib, audit, requireOwner }) {
  const { assertSafeId, rateLimit } = lib
  const router = express.Router()
  router.use(requireOwner)

  const limiter = (limit, what) => rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: `Too many ${what}; try again in a minute` })
  })

  router.get('/templates', (req, res) => res.json({
    success: true,
    templates: describeTemplates(),
    themes: THEMES,
    sizes: describeSizes(),
    inlineTools: tools.inlineTools()
  }))

  router.post('/preview', limiter(PREVIEWS_PER_MINUTE, 'previews'), async (req, res) => {
    const { html, errors } = await build(req.body)
    res.json({ success: true, html, errors })
  })

  router.post('/renders', limiter(RENDERS_PER_MINUTE, 'renders'), async (req, res) => {
    const { card, html, calls, errors } = await build(req.body)
    if (errors.length) {
      return res.status(422).json({ success: false, error: `Fix the inline tool errors first (${errors.length})`, errors })
    }
    const { width, height } = SIZES[card.size]
    const png = await render.htmlToPng(html, { width, height })
    const meta = await store.save({ card, width, height, png })
    audit(req, 'render.create', meta.id, { template: card.template, theme: card.theme, size: card.size, bytes: meta.bytes, calls })
    res.status(201).json({ success: true, render: meta })
  })

  router.get('/renders', async (req, res) => res.json({ success: true, renders: await store.list() }))

  router.get('/renders/:id/png', async (req, res) => {
    const id = assertSafeId(req.params.id)
    const file = await store.pngPath(id)
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Content-Disposition', `attachment; filename="card-${id}.png"`)
    res.type('png').sendFile(file)
  })

  router.delete('/renders/:id', async (req, res) => {
    const id = assertSafeId(req.params.id)
    await store.remove(id)
    audit(req, 'render.delete', id, {})
    res.json({ success: true })
  })

  return router
}

module.exports = { createRouter }
