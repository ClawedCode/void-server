// Player routes, mounted at /players on the owner-guarded MUD router.
const createPlayersRouter = ({ express, service, asyncRoute, broadcast }) => {
  const router = express.Router()
  const route = (handler) => asyncRoute(async (req, res) => res.json(await handler(req)))

  router.get('/', route(async () => ({ players: await service.list() })))
  router.post('/', route(async (req) => {
    const player = await service.create(req.body)
    broadcast('player:created', { id: player.id, name: player.name })
    return player
  }))
  router.get('/:id', route((req) => service.get(req.params.id)))
  router.put('/:id', route(async (req) => {
    const player = await service.update(req.params.id, req.body)
    broadcast('player:updated', { id: player.id })
    return player
  }))
  router.delete('/:id', route(async (req) => {
    const result = await service.remove(req.params.id)
    broadcast('player:deleted', { id: req.params.id })
    return result
  }))
  router.put('/:id/avatar', route(async (req) => {
    const player = await service.setAvatar(req.params.id, req.body)
    broadcast('player:updated', { id: player.id })
    return player
  }))
  router.get('/:id/avatar', asyncRoute(async (req, res) => {
    const info = await service.avatarInfo(req.params.id)
    if (!info) return res.status(404).json({ success: false, error: 'Avatar not found' })
    res.sendFile(info.file, { headers: { 'Content-Type': info.mimeType, 'X-Content-Type-Options': 'nosniff' } })
  }))

  return router
}

module.exports = { createPlayersRouter }
