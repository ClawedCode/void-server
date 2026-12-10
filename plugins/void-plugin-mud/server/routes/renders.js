// Turn-card routes, mounted at /games on the owner-guarded MUD router. Errors are JSON
// (never echoed into HTML). Rendering is rate limited; serving a saved PNG is not.
const CARD_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"

const createRendersRouter = ({ express, generator, asyncRoute, aiLimit, assertSafeId }) => {
  const router = express.Router()

  router.param('gameId', (req, res, next, gameId) => {
    assertSafeId(gameId, 'game id')
    next()
  })

  // A missing PNG is rendered on demand, so only then does the request count against the limit
  const limitWhenRendering = (req, res, next) => {
    generator.hasPng(req.params.gameId, req.params.n)
      .then(saved => (saved ? next() : aiLimit(req, res, next)))
      .catch(next)
  }

  router.get('/:gameId/renders/turn-:n(\\d+).html', asyncRoute(async (req, res) => {
    const html = await generator.readHtml(req.params.gameId, req.params.n)
    res.set({
      'Content-Security-Policy': CARD_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store'
    }).type('html').send(html)
  }))

  router.get('/:gameId/renders/turn-:n(\\d+).png', limitWhenRendering, asyncRoute(async (req, res) => {
    const png = await generator.readPng(req.params.gameId, req.params.n)
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }).type('png').send(png)
  }))

  // Re-renders one card; a PNG failure is reported in renderError while the HTML is still saved
  router.post('/:gameId/renders/turn-:n(\\d+)', aiLimit, asyncRoute(async (req, res) => {
    const n = Number(req.params.n)
    const { pngPath, renderError } = await generator.saveTurn(req.params.gameId, n)
    const body = { turn: n, html: `turn-${n}.html`, png: pngPath ? `turn-${n}.png` : null }
    res.json(renderError ? { ...body, renderError } : body)
  }))

  router.post('/:gameId/renders/generate-all', aiLimit, asyncRoute(async (req, res) => {
    res.json(await generator.saveAll(req.params.gameId))
  }))

  return router
}

module.exports = { createRendersRouter, CARD_CSP }
