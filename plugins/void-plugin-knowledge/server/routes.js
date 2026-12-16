// Owner-only API under /api/knowledge:
//
//   GET   /status               graph connection, source count, the User-Agent fetches send
//   GET   /sources              every source with its latest revision (no passage lists)
//   GET   /sources/:id          one source with every revision (passage lists included)
//   POST  /sources              { input, lang? } add a Wikipedia article or a page; fetches it once, now
//   POST  /sources/:id/refresh  fetch again; a changed source gains a revision, nothing is overwritten
//   PATCH /sources/:id          { archived?, refreshEvery? } stop or resume offering a source to chat (its memories
//                               stay); check it daily, weekly or monthly, or not (null) (scheduled.js)
//   DELETE /sources/:id         delete a source and the memories of all its revisions
//   GET   /search?q=            what chat would be sent for q, and for each matching passage whether it was sent
//
// Adding, refreshing, archiving, scheduling and deleting are audited (plugin.knowledge.source.add|refresh|archive|
// schedule|delete) with the source id, kind, host and counts, never titles or text. Nothing here fetches on its own:
// only the owner's add and refresh do, and the scheduled refresh of a source the owner set an interval on.
const ADDS_PER_MINUTE = 20
const SEARCHES_PER_MINUTE = 60
const { EVERY, JOB } = require('./scheduled')

const summary = (source) => {
  const { revisions, ...rest } = source
  const latest = revisions.at(-1)
  const { chunks, retired, ...meta } = latest || {}
  return {
    ...rest,
    revisionCount: revisions.length,
    latest: latest ? { ...meta, passages: chunks.length, flagged: chunks.filter(c => c.signals.length).length } : null
  }
}

const detail = (source) => ({
  ...summary(source),
  revisions: source.revisions.map(({ chunks, ...meta }) => ({
    ...meta,
    passages: chunks.length,
    flagged: chunks.filter(c => c.signals.length).length,
    chunks: chunks.map(({ memoryId, signals, supersedes }) => ({ memoryId, signals, ...(supersedes && { supersedes }) }))
  }))
})

const hostOf = (url) => (URL.canParse(url) ? new URL(url).hostname : '')

// The scheduler job's state as the page needs it (the owner can pause it under Settings › Jobs)
const jobOf = (status) => status && {
  enabled: status.enabled,
  running: status.running,
  nextRun: status.nextRun,
  lastRun: status.lastRun,
  lastResult: status.lastResult
}

function createRouter ({ express, store, ingest, scheduled, schedule, context, memoryScope, web, lib, audit, requireOwner }) {
  const { assertSafeId, rateLimit, HttpError } = lib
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
  // One window for every change that fetches or deletes
  // (refused ones do not count: the web capability has its own per-plugin limits on fetches)
  const changeLimit = rateLimit({
    windowMs: 60_000,
    limit: ADDS_PER_MINUTE,
    skipFailedRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: 'Too many sources added, refreshed or deleted; try again in a minute' })
  })
  const sourceOf = async (raw) => {
    const id = assertSafeId(raw)
    const source = await store.get(id)
    if (!source) throw new HttpError(404, 'No such source')
    return source
  }

  router.get('/status', async (req, res) => res.json({
    success: true,
    graph: await memoryScope.available(),
    scope: memoryScope.scope,
    sources: (await store.list()).length,
    userAgent: web.userAgent,
    refreshIntervals: EVERY,
    refreshJob: jobOf(schedule.get(JOB.id))
  }))

  router.get('/sources', async (req, res) => res.json({ success: true, sources: (await store.list()).map(summary) }))

  router.get('/sources/:id', async (req, res) => res.json({ success: true, source: detail(await sourceOf(req.params.id)) }))

  router.post('/sources', changeLimit, async (req, res) => {
    const { input, lang } = req.body || {}
    const { source } = await ingest.add(input, { lang })
    const latest = source.revisions.at(-1)
    audit(req, 'source.add', source.id, { kind: source.kind, host: hostOf(source.url), passages: latest.chunks.length, flagged: latest.chunks.filter(c => c.signals.length).length })
    res.status(201).json({ success: true, source: summary(source) })
  })

  router.post('/sources/:id/refresh', changeLimit, async (req, res) => {
    const { id } = await sourceOf(req.params.id)
    const { source, changed } = await scheduled.refresh(id, { req })
    res.json({ success: true, changed, source: summary(source) })
  })

  router.patch('/sources/:id', async (req, res) => {
    const { id } = await sourceOf(req.params.id)
    const body = req.body || {}
    const { archived, refreshEvery } = body
    const hasArchived = Object.hasOwn(body, 'archived')
    const hasEvery = Object.hasOwn(body, 'refreshEvery')
    if (!hasArchived && !hasEvery) throw new HttpError(400, 'Send archived or refreshEvery')
    if (hasArchived && typeof archived !== 'boolean') throw new HttpError(400, 'archived must be true or false')
    let source = null
    // The schedule first: setEvery refuses an interval it does not offer before anything is written
    if (hasEvery) {
      source = await scheduled.setEvery(id, refreshEvery)
      audit(req, 'source.schedule', id, { every: refreshEvery })
    }
    if (hasArchived) {
      source = await store.setArchived(id, archived)
      audit(req, 'source.archive', id, { archived })
    }
    res.json({ success: true, source: summary(source) })
  })

  router.delete('/sources/:id', changeLimit, async (req, res) => {
    const { id } = await sourceOf(req.params.id)
    const { source, removed } = await ingest.remove(id)
    audit(req, 'source.delete', id, { kind: source.kind, revisions: source.revisions.length, removed })
    res.json({ success: true, removed })
  })

  router.get('/search', limiter(SEARCHES_PER_MINUTE, 'searches'), async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    if (!q || q.length > 500) throw new HttpError(400, 'q must be 1-500 characters')
    // The same selection and sizing as the chat provider, so `sent` is exactly what chat gets
    const { text, tokens, maxTokens, results } = await context.preview(q)
    res.json({
      success: true,
      sent: { text, tokens, maxTokens },
      results: results.map(({ source, revision, eligible, ...hit }) => ({
        ...hit,
        source: source && { id: source.id, title: source.title, kind: source.kind, url: source.url },
        revision: revision && { n: revision.n, revisionId: revision.revisionId, retrievedAt: revision.retrievedAt, permalink: revision.permalink }
      }))
    })
  })

  // A 409 for a source already in the ledger names it, so the page can point at it
  router.use(lib.createErrorHandler({ fields: (err) => (err.sourceId ? { sourceId: err.sourceId } : {}) }))
  return router
}

module.exports = { createRouter, summary, detail }
