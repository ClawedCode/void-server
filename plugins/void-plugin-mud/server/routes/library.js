// Library routes, mounted at /library on the owner-guarded MUD router.
const { KINDS } = require('../services/content-service')

const createLibraryRouter = ({ express, service, asyncRoute, broadcast, aiLimit }) => {
  const router = express.Router()
  const notify = (event, payload) => broadcast(`library:${event}`, payload)
  const route = (handler) => asyncRoute(async (req, res) => res.json(await handler(req)))

  // Saves and notifies; `payloadOf` picks what the event carries
  const mutation = (event, run, payloadOf = (result) => ({ id: result.id })) => route(async (req) => {
    const result = await run(req)
    notify(event, payloadOf(result, req))
    return result
  })

  // ===== assets =====
  for (const [kind, { singular }] of Object.entries(KINDS)) {
    router.get(`/${kind}`, route(async () => ({ [kind]: await service.list(kind) })))
    router.post(`/${kind}/generate`, aiLimit, route(async (req) => {
      const { count, themeId, theme, prompt } = req.body || {}
      const entries = await service.generateEntries(kind, { theme: theme || themeId || null, count, prompt })
      notify(`${kind}-generated`, { count: entries.length })
      return { [kind]: entries }
    }))
    router.get(`/${kind}/:id`, route((req) => service.get(kind, req.params.id)))
    router.post(`/${kind}`, mutation(`${singular}-created`, (req) => service.create(kind, req.body)))
    router.put(`/${kind}/:id`, mutation(`${singular}-updated`, (req) => service.update(kind, req.params.id, req.body)))
    router.delete(`/${kind}/:id`, mutation(`${singular}-deleted`, (req) => service.remove(kind, req.params.id), (_, req) => ({ id: req.params.id })))
  }

  // ===== themes =====
  router.get('/themes', route(async () => ({ themes: await service.themes.list() })))
  router.get('/themes/:id', route((req) => service.themes.get(req.params.id)))
  router.post('/themes', mutation('theme-created', (req) => service.themes.create(req.body)))
  router.put('/themes/:id', mutation('theme-updated', (req) => service.themes.update(req.params.id, req.body)))
  router.delete('/themes/:id', mutation('theme-deleted', (req) => service.themes.remove(req.params.id), (_, req) => ({ id: req.params.id })))
  router.post('/themes/:id/enrich-affinity', aiLimit, mutation(
    'affinity-enriched',
    (req) => service.themes.enrichAffinity(req.params.id),
    (result, req) => ({ themeId: req.params.id, summary: result })
  ))

  // ===== maps (fixed paths before /maps/:id) =====
  router.get('/maps', route(() => service.maps.list()))
  router.get('/maps/index', route(() => service.maps.index()))
  router.post('/maps/generate', aiLimit, route((req) => {
    const { themeId, theme, seed, templateId, size, config } = req.body || {}
    return service.maps.generate({ theme: theme || themeId, seed, templateId, size, config })
  }))
  router.get('/maps/:id', route((req) => service.maps.get(req.params.id)))
  router.post('/maps', mutation('map-saved', (req) => service.maps.save(req.body), (map) => map))
  router.put('/maps/:id', mutation('map-updated', (req) => service.maps.update(req.params.id, req.body), (map) => map))
  router.delete('/maps/:id', mutation('map-deleted', (req) => service.maps.remove(req.params.id), (_, req) => ({ id: req.params.id })))
  router.post('/maps/:id/use', route((req) => service.maps.use(req.params.id)))

  // ===== templates =====
  router.get('/templates', route(() => service.templates.list()))
  router.get('/templates/:id', route((req) => service.templates.get(req.params.id)))
  router.post('/templates', mutation('template-created', (req) => service.templates.create(req.body)))
  router.put('/templates/:id', mutation('template-updated', (req) => service.templates.update(req.params.id, req.body)))
  router.delete('/templates/:id', mutation('template-deleted', (req) => service.templates.remove(req.params.id), (_, req) => ({ id: req.params.id })))

  // ===== invitations =====
  router.get('/invitations', route(() => service.invitations.list()))
  router.post('/invitations/generate', aiLimit, route(async (req) => {
    const { count, themeId, theme, prompt } = req.body || {}
    const added = await service.invitations.generate({ theme: theme || themeId || null, count, prompt })
    notify('invitations-generated', { count: added.length })
    return { invitations: added }
  }))
  router.get('/invitations/theme/:themeId', route((req) => service.invitations.byTheme(req.params.themeId)))
  router.get('/invitations/:id', route((req) => service.invitations.get(req.params.id)))
  router.post('/invitations', mutation('invitation-created', (req) => service.invitations.create(req.body)))
  router.put('/invitations/:id', mutation('invitation-updated', (req) => service.invitations.update(req.params.id, req.body)))
  router.delete('/invitations/:id', mutation('invitation-deleted', (req) => service.invitations.remove(req.params.id), (_, req) => ({ id: req.params.id })))
  router.post('/invitations/:id/use', route((req) => service.invitations.use(req.params.id)))

  return router
}

module.exports = { createLibraryRouter }
