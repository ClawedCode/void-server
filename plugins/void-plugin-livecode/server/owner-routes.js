// Owner-only routes under the plugin's API path: the session, the pending queue, blocks and the approved list.
// Every change is audited as plugin.livecode.<action> with ids and switches, never suggestion text or tokens.
// connections (server/connections.js): tells other plugins about a new session; makes quote cards over the bus.
const { MAX_TEXT, MAX_TITLE } = require('./sanitize')

// The owner's view of state: everything except the address hashes
const ownerView = ({ session, pending, blocked }) => ({
  session,
  pending: pending.map(({ ipHash, ...item }) => item),
  blocked: blocked.map(({ ipHash, ...entry }) => entry)
})

function createOwnerRouter ({ express, store, approved, sanitizer, lib, audit, requireOwner, onChange, connections }) {
  const { assertSafeId, HttpError } = lib
  const router = express.Router()
  router.use(requireOwner)

  // A JSON object body with only the allowed keys
  const bodyOf = (req, allowed) => {
    const body = req.body ?? {}
    if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object')
    const unknown = Object.keys(body).find(key => !allowed.includes(key))
    if (unknown) throw new HttpError(400, `Unknown field: ${unknown}`)
    return body
  }

  // After a change: tells open owner pages and answers with fields
  const changed = (res, fields = {}) => {
    onChange()
    res.json({ success: true, ...fields })
  }

  router.get('/state', async (req, res) => res.json({ success: true, ...ownerView(await store.read()) }))

  router.post('/session', async (req, res) => {
    const title = sanitizer.operatorText(bodyOf(req, ['title']).title, { field: 'title', max: MAX_TITLE })
    const session = await store.openSession(title)
    audit(req, 'session.open', session.id, {})
    connections.sessionOpened(session)
    onChange()
    res.status(201).json({ success: true, session })
  })

  router.post('/session/close', async (req, res) => {
    const { session, pending } = await store.closeSession()
    audit(req, 'session.close', session.id, { pending })
    changed(res)
  })

  router.put('/session/submissions', async (req, res) => {
    const { open } = bodyOf(req, ['open'])
    if (typeof open !== 'boolean') throw new HttpError(400, 'open must be true or false')
    const session = await store.setSubmissions(open)
    audit(req, 'submissions.update', session.id, { open })
    changed(res, { session })
  })

  router.post('/session/token', async (req, res) => {
    const session = await store.rotateToken()
    audit(req, 'token.rotate', session.id, {})
    changed(res, { session })
  })

  // Approve as sent, or with the operator's edited text ({ text })
  router.post('/suggestions/:id/approve', async (req, res) => {
    const id = assertSafeId(req.params.id)
    const { text: edit } = bodyOf(req, ['text'])
    const text = edit === undefined ? null : sanitizer.operatorText(edit, { field: 'text', max: MAX_TEXT })
    const { item, session } = await store.pendingItem(id)
    const queued = await approved.add({
      id,
      text: text ?? item.text,
      name: item.name,
      signals: item.signals,
      sessionId: session?.id ?? null,
      edited: text !== null && text !== item.text,
      submittedAt: item.at
    })
    await store.markApproved(id, { id, text: queued.payload.text, name: item.name, approvedAt: queued.payload.approvedAt })
    audit(req, 'suggestion.approve', id, { edited: queued.payload.edited, signals: item.signals })
    changed(res, { item: queued })
  })

  router.post('/suggestions/:id/reject', async (req, res) => {
    const item = await store.reject(assertSafeId(req.params.id))
    audit(req, 'suggestion.reject', item.id, { signals: item.signals })
    changed(res)
  })

  router.post('/suggestions/:id/block', async (req, res) => {
    const { submitter, removed } = await store.block(assertSafeId(req.params.id))
    audit(req, 'submitter.block', submitter, { removed })
    changed(res, { submitter, removed })
  })

  router.delete('/suggestions', async (req, res) => {
    const cleared = await store.clear()
    audit(req, 'suggestion.clear', null, { count: cleared })
    changed(res, { cleared })
  })

  router.delete('/blocked/:submitter', async (req, res) => {
    const submitter = assertSafeId(req.params.submitter)
    await store.unblock(submitter)
    audit(req, 'submitter.unblock', submitter, {})
    changed(res)
  })

  router.get('/approved', async (req, res) => res.json({ success: true, items: await approved.list() }))

  // A quote card of an approved suggestion, rendered by the cards plugin over the plugin bus
  router.post('/approved/:id/card', async (req, res) => {
    const id = assertSafeId(req.params.id)
    const item = (await approved.list()).find(i => i.id === id)
    if (!item) throw new HttpError(404, 'No such approved suggestion')
    const card = await connections.cardFor(item.payload)
    audit(req, 'approved.card', id, { card: card.id })
    res.status(201).json({ success: true, card })
  })

  return router
}

module.exports = { createOwnerRouter }
