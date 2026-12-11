// Owner-only API under /api/discord. Tier changes, settings changes, going live and token changes are
// audited (plugin.discord.*) with ids and changed keys, never values. The token is write-only.
const { SNOWFLAKE } = require('./settings')
const { DAY_MS } = require('./rate-store')

const TOKEN = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/
const MAX_TOKEN = 120
const HASH = /^[0-9a-f]{16}$/
const MAX_NOTE = 200

function createRouter ({ express, runtime, ai, lib, audit, requireOwner, workerStatus }) {
  const { asyncRoute, HttpError } = lib
  const { TIERS } = lib.agentSafety
  const router = express.Router()
  router.use(requireOwner)
  router.use(express.json())

  router.get('/status', asyncRoute(async (req, res) => {
    res.json({
      success: true,
      worker: workerStatus(),
      connection: runtime.connection(),
      settings: runtime.settings(),
      tokenSet: await runtime.tokenSet(),
      rate: runtime.rate(),
      outboxCount: runtime.outbox().length,
      counts24h: await runtime.archive.counts({ sinceMs: DAY_MS })
    })
  }))

  router.put('/settings', asyncRoute(async (req, res) => {
    const { confirmLive, ...patch } = req.body || {}
    const goingLive = patch.dryRun === false && runtime.settings().dryRun === true
    if (goingLive && confirmLive !== true) throw new HttpError(400, 'Leaving dry run sends real messages: repeat the request with confirmLive: true')
    const result = await runtime.updateSettings(patch)
    if (result.error) throw new HttpError(400, result.error)
    if (result.changed.length) audit(req, 'settings.update', null, { changed: result.changed })
    if (goingLive) audit(req, 'live.enable', null, {})
    res.json({ success: true, settings: result.value })
  }))

  router.put('/token', asyncRoute(async (req, res) => {
    const token = req.body?.token
    if (typeof token !== 'string' || token.length > MAX_TOKEN || !TOKEN.test(token)) {
      throw new HttpError(400, 'That does not look like a Discord bot token (three dot-separated parts from the Developer Portal)')
    }
    await runtime.setToken(token)
    audit(req, 'token.set', null, {})
    res.json({ success: true, tokenSet: true })
  }))

  router.delete('/token', asyncRoute(async (req, res) => {
    const removed = await runtime.deleteToken()
    if (removed) audit(req, 'token.delete', null, {})
    res.json({ success: true, tokenSet: false })
  }))

  router.get('/templates', (req, res) => {
    res.json({ success: true, templates: ai.templates.list() })
  })

  router.get('/people', asyncRoute(async (req, res) => {
    res.json({ success: true, people: await runtime.people() })
  }))

  router.put('/people/:id', asyncRoute(async (req, res) => {
    const { id } = req.params
    const { tier, note = '' } = req.body || {}
    if (!SNOWFLAKE.test(id)) throw new HttpError(400, 'id must be a Discord user id (17-20 digits)')
    if (!TIERS.includes(tier)) throw new HttpError(400, `tier must be one of ${TIERS.join(', ')}`)
    if (typeof note !== 'string' || note.length > MAX_NOTE) throw new HttpError(400, `note must be text of at most ${MAX_NOTE} characters`)
    const record = await runtime.setPerson(id, { tier, note })
    audit(req, 'trust.set', id, { tier })
    res.json({ success: true, person: { id, tier: record.tier, note: record.note } })
  }))

  router.get('/blocks', asyncRoute(async (req, res) => {
    res.json({ success: true, blocks: await runtime.blocks() })
  }))

  router.delete('/blocks/:hash', asyncRoute(async (req, res) => {
    const { hash } = req.params
    if (!HASH.test(hash)) throw new HttpError(400, 'hash must be 16 hex digits')
    if (!(await runtime.unblock(hash))) throw new HttpError(404, 'No such block')
    audit(req, 'block.remove', hash, {})
    res.json({ success: true })
  }))

  router.get('/outbox', (req, res) => {
    res.json({ success: true, dryRun: runtime.settings().dryRun, outbox: runtime.outbox() })
  })

  router.delete('/outbox', (req, res) => {
    runtime.clearOutbox()
    res.json({ success: true })
  })

  router.get('/archive', asyncRoute(async (req, res) => {
    const { limit = '100', code } = req.query
    if (typeof limit !== 'string' || !/^\d{1,3}$/.test(limit)) throw new HttpError(400, 'limit must be a number from 1 to 500')
    if (code !== undefined && (typeof code !== 'string' || !/^[a-z][a-z0-9_.-]{0,40}$/.test(code))) throw new HttpError(400, 'code must be a code prefix such as guard.')
    res.json({ success: true, events: await runtime.archive.recent({ limit: Number(limit), code }) })
  }))

  return router
}

module.exports = { createRouter }
