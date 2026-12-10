// Game routes, mounted at /games on the owner-guarded MUD router. aiLimit guards every
// route that calls the LLM or renders a turn card.
const createGamesRouter = ({ express, factory, orchestrator, repo, asyncRoute, broadcast = () => {}, aiLimit, assertSafeId }) => {
  const router = express.Router()
  const route = (handler) => asyncRoute(async (req, res) => res.json(await handler(req)))
  const body = (req) => req.body || {}

  router.param('gameId', (req, res, next, gameId) => {
    assertSafeId(gameId, 'game id')
    next()
  })

  router.get('/', route(async () => ({ games: await repo.list() })))

  // Creates a game; with autoGenerate, turns are generated in the background (progress via events)
  router.post('/', aiLimit, route(async (req) => {
    const { theme, hostPlayerId, playerPlayerId, mapId, templateId, seed, autoGenerate = false, maxTurns } = body(req)
    const metadata = await factory.create({ theme, hostPlayerId, playerPlayerId, mapId, templateId, seed })
    broadcast('game:progress', { gameId: metadata.gameId, stage: 'created', turn: null })
    const generating = autoGenerate === true
    if (generating) await orchestrator.startResume(metadata.gameId, { maxTurns })
    return { gameId: metadata.gameId, metadata, generating }
  }))

  // busy: a generation (e.g. a background resume) currently holds the game
  router.get('/:gameId', route(async (req) => ({ ...(await repo.load(req.params.gameId)), busy: orchestrator.isBusy(req.params.gameId) })))
  router.delete('/:gameId', route((req) => orchestrator.deleteGame(req.params.gameId)))

  router.post('/:gameId/resume', aiLimit, route((req) => orchestrator.startResume(req.params.gameId, { maxTurns: body(req).maxTurns })))
  router.post('/:gameId/next-turn', aiLimit, route((req) => orchestrator.nextTurn(req.params.gameId)))

  // ===== interactive builder =====
  router.post('/:gameId/turn/generate/action', aiLimit, route((req) =>
    orchestrator.generateAction(req.params.gameId, { turn: body(req).turn ?? body(req).turnNumber })))
  router.post('/:gameId/turn/generate/narration', aiLimit, route((req) => {
    const { playerAction, turn, turnNumber } = body(req)
    return orchestrator.generateNarration(req.params.gameId, { playerAction, turn: turn ?? turnNumber })
  }))
  router.post('/:gameId/turn/rewrite-action', aiLimit, route((req) => {
    const { action, instruction, customPrompt } = body(req)
    return orchestrator.rewriteAction(req.params.gameId, { action, instruction: instruction ?? customPrompt })
  }))
  router.post('/:gameId/regenerate-narration', aiLimit, route((req) => {
    const { turn, turnNumber, rolls } = body(req)
    return orchestrator.regenerateNarration(req.params.gameId, { turn: turn ?? turnNumber, rolls })
  }))

  router.put('/:gameId/turn/:n', aiLimit, route((req) => orchestrator.saveTurn(req.params.gameId, req.params.n, req.body)))
  router.delete('/:gameId/turn/:n', route((req) => orchestrator.deleteTurns(req.params.gameId, req.params.n)))

  router.put('/:gameId/area/:areaId', route((req) => orchestrator.updateArea(req.params.gameId, req.params.areaId, req.body)))

  // ===== prelude: invitation, response, opening narration =====
  router.put('/:gameId/invitation', route((req) => orchestrator.setInvitation(req.params.gameId, body(req).text)))

  router.post('/:gameId/invitation/response', aiLimit, route((req) => orchestrator.generateInvitationResponse(req.params.gameId)))
  router.put('/:gameId/invitation/response', aiLimit, route((req) => orchestrator.setInvitationResponse(req.params.gameId, body(req).text)))
  router.delete('/:gameId/invitation/response', route((req) => orchestrator.deleteInvitationResponse(req.params.gameId)))

  router.post('/:gameId/opening-narration', aiLimit, route((req) => orchestrator.generateOpeningNarration(req.params.gameId)))
  router.put('/:gameId/opening-narration', aiLimit, route((req) => orchestrator.setOpeningNarration(req.params.gameId, body(req).text)))
  router.delete('/:gameId/opening-narration', route((req) => orchestrator.deleteOpeningNarration(req.params.gameId)))

  return router
}

module.exports = { createGamesRouter }
