// Owner-only API under /api/peer-chat (the mount path can change). Owner actions are audited as plugin.chat.<action>
// with ids, lengths and changed keys, never message text:
//   GET    /status                                       settings, this server, whether federation is on
//   PUT    /settings                                     { enabled?, inbound?, maxChars?, perHour? }
//   GET    /peers                                        federation peers with their chat state
//   PUT    /peers/:serverId                              { allow?, block? }
//   GET    /conversations                                summaries, newest first
//   GET    /conversations/:serverId                      one conversation and its peer's state
//   DELETE /conversations/:serverId                      delete it (this server's copy)
//   POST   /conversations/:serverId/messages             { text }: keep and send
//   POST   /conversations/:serverId/messages/:id/retry   send a failed message again
//   POST   /conversations/:serverId/messages/:id/memory  { memoryId }: record that the owner saved it as a memory
const { LIMITS, INBOUND, charCount, applySettingsPatch, decide, cleanText, isMessageId, isMemoryId } = require('./policy')

const SENDS_PER_MINUTE = 30

// The owner-facing reason a peer cannot take part
const REASONS = {
  off: 'Peer chat is off: turn it on in Settings',
  blocked: 'You blocked this peer in peer chat',
  'key-changed': 'This peer\'s key changed since you allowed it: allow it again if you still want to',
  'not-verified': 'Only verified peers can take part: verify it on the Federation page, or allow it here',
  'not-allowed': 'Only peers you allow can take part: allow it here'
}

function createRouter ({ express, federation, store, chat, lib, audit, requireOwner }) {
  const { assertSafeId, rateLimit, HttpError, secretKinds } = lib
  const router = express.Router()
  router.use(requireOwner)

  const bad = (message) => new HttpError(400, message)
  const sendLimiter = rateLimit({
    windowMs: 60_000,
    limit: SENDS_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: 'Too many messages; try again in a minute' })
  })

  const peerState = (settings, peer) => {
    const entry = settings.peers[peer.serverId] || {}
    const decision = decide(settings, peer)
    return {
      ...peer,
      allowed: decision.allowed,
      reason: decision.allowed ? null : decision.reason,
      reasonText: decision.allowed ? null : REASONS[decision.reason],
      explicitAllow: decision.explicit,
      blocked: Boolean(entry.block)
    }
  }

  const findPeer = (serverId) => federation.peers().find(p => p.serverId === serverId) || null

  // The peer the owner may write to now, with the settings read; refuses when chat is off, the peer is unknown
  // (or blocked on the Federation page) or the policy leaves it out
  const writablePeer = async (serverId) => {
    const settings = await store.readSettings()
    if (!settings.enabled) throw new HttpError(409, REASONS.off)
    const peer = findPeer(serverId)
    if (!peer) throw new HttpError(404, 'Unknown peer, or blocked on the Federation page')
    const decision = decide(settings, peer)
    if (!decision.allowed) throw new HttpError(403, REASONS[decision.reason])
    return { settings, peer }
  }

  router.get('/status', async (req, res) => {
    const enabled = federation.enabled()
    res.json({
      success: true,
      settings: await store.readSettings(),
      identity: enabled ? federation.identity() : null,
      federation: { enabled },
      limits: { maxChars: LIMITS.maxChars, perHour: LIMITS.perHour, perMinute: LIMITS.perMinute, maxMessages: LIMITS.maxMessages },
      inbound: INBOUND
    })
  })

  router.put('/settings', async (req, res) => {
    let changed = []
    const settings = await store.updateSettings((current) => {
      const result = applySettingsPatch(current, req.body)
      if (result.error) throw bad(result.error)
      changed = result.changed
      return result.settings
    })
    if (changed.length) audit(req, 'settings.update', null, { changed })
    res.json({ success: true, settings })
  })

  router.get('/peers', async (req, res) => {
    const settings = await store.readSettings()
    res.json({ success: true, peers: federation.peers().map(p => peerState(settings, p)) })
  })

  router.put('/peers/:serverId', async (req, res) => {
    const serverId = assertSafeId(req.params.serverId)
    const { allow, block } = req.body || {}
    if (allow === undefined && block === undefined) throw bad('Send allow and/or block')
    if ((allow !== undefined && typeof allow !== 'boolean') || (block !== undefined && typeof block !== 'boolean')) throw bad('allow and block are true or false')
    const peer = findPeer(serverId)
    if (!peer && (allow || block === false)) throw new HttpError(404, 'Unknown peer, or blocked on the Federation page')
    const settings = await store.updateSettings((current) => {
      const entry = { ...(current.peers[serverId] || {}) }
      const at = new Date().toISOString()
      if (allow === true) entry.allow = { publicKey: peer.publicKey, at }
      if (allow === false) delete entry.allow
      if (block === true) entry.block = { at }
      if (block === false) delete entry.block
      const peers = { ...current.peers }
      if (entry.allow || entry.block) peers[serverId] = entry
      else delete peers[serverId]
      return { ...current, peers }
    })
    audit(req, 'peer.update', serverId, { ...(allow !== undefined && { allow }), ...(block !== undefined && { block }) })
    res.json({ success: true, peer: peer ? peerState(settings, peer) : null })
  })

  router.get('/conversations', async (req, res) => {
    res.json({ success: true, conversations: await store.list() })
  })

  router.get('/conversations/:serverId', async (req, res) => {
    const serverId = assertSafeId(req.params.serverId)
    const [conversation, settings] = await Promise.all([store.get(serverId), store.readSettings()])
    const peer = findPeer(serverId)
    res.json({
      success: true,
      conversation: conversation || { version: 1, serverId, peerName: peer?.displayName || null, messages: [] },
      peer: peer ? peerState(settings, peer) : null
    })
  })

  router.delete('/conversations/:serverId', async (req, res) => {
    const serverId = assertSafeId(req.params.serverId)
    await store.remove(serverId)
    audit(req, 'conversation.delete', serverId, {})
    res.json({ success: true })
  })

  router.post('/conversations/:serverId/messages', sendLimiter, async (req, res) => {
    const serverId = assertSafeId(req.params.serverId)
    const { settings, peer } = await writablePeer(serverId)

    const text = cleanText(req.body?.text)
    if (!text) throw bad('Write a message first')
    if (charCount(text) > settings.maxChars) throw bad(`A message is at most ${settings.maxChars} characters`)
    const secrets = secretKinds(text)
    if (secrets.length) throw new HttpError(422, `This message looks like it holds a secret (${secrets.join(', ')}): take it out before sending`)

    const message = await chat.send(peer, text)
    audit(req, 'message.send', serverId, { id: message.id, chars: charCount(text), status: message.status, ...(message.code && { code: message.code }) })
    res.status(201).json({ success: true, message })
  })

  router.post('/conversations/:serverId/messages/:id/retry', sendLimiter, async (req, res) => {
    const serverId = assertSafeId(req.params.serverId)
    const id = req.params.id
    if (!isMessageId(id)) throw bad('Not a message id')
    await writablePeer(serverId)
    const message = await chat.retry(serverId, id)
    audit(req, 'message.retry', serverId, { id, status: message.status, ...(message.code && { code: message.code }) })
    res.json({ success: true, message })
  })

  router.post('/conversations/:serverId/messages/:id/memory', async (req, res) => {
    const serverId = assertSafeId(req.params.serverId)
    const id = req.params.id
    if (!isMessageId(id)) throw bad('Not a message id')
    const memoryId = req.body?.memoryId
    if (!isMemoryId(memoryId)) throw bad('memoryId is the id of the memory you saved')
    const message = await store.updateMessage(serverId, id, (m) => { m.memoryId = memoryId })
    audit(req, 'message.save-memory', serverId, { id, memoryId })
    res.json({ success: true, message })
  })

  return router
}

module.exports = { createRouter }
