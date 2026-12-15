// Peer chat over the federation capability: receiving a peer's message (kind "message") and sending the owner's.
// A received message is checked against the owner's policy (on, not blocked, verified or allowed), its size and
// the peer's rate limit, cleaned (policy.cleanText) and kept with the injection signals its raw text raised. It
// is shown to the owner as plain text and goes nowhere else: no model, no memory, no chat context.
const crypto = require('crypto')
const { decide, cleanText, charCount, isMessageId } = require('./policy')

const KIND = 'message'
const STUCK_MS = 2 * 60 * 1000

const refusal = (HttpError, status, code, message) => Object.assign(new HttpError(status, message), { code })

// What the sender is told when the policy says no: the same words whether chat is off, the sender is blocked or
// not allowed, so a refusal does not tell a peer which of these it is
const NOT_ACCEPTED = 'This server is not taking chat messages from you'

const newMessageId = () => `m-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`

function createChat ({ federation, store, limiter, lib, notify = () => {}, log }) {
  const { HttpError, detectInjection } = lib

  /** The federation handler for kind "message": payload { id, text } from `from` (who signed it) */
  const receive = async (payload, { from, sentAt, transport }) => {
    const settings = await store.readSettings()
    const decision = decide(settings, from)
    if (!decision.allowed) {
      log.info(`Refused a message from ${from.serverId}: ${decision.reason}`)
      throw refusal(HttpError, 403, 'not-accepted', NOT_ACCEPTED)
    }
    if (!isMessageId(payload.id) || typeof payload.text !== 'string') {
      throw refusal(HttpError, 400, 'invalid', 'A chat message is { id, text }')
    }
    const text = cleanText(payload.text)
    if (!text) throw refusal(HttpError, 400, 'invalid', 'The message is empty')
    if (charCount(text) > settings.maxChars) {
      throw refusal(HttpError, 413, 'too-long', `Messages to this server are at most ${settings.maxChars} characters`)
    }
    // The sender trying again after a lost answer: already kept, nothing to count
    if (await store.hasMessage(from.serverId, 'in', payload.id)) return { received: true }
    if (!limiter.take(from.serverId, settings.perHour)) {
      log.info(`Refused a message from ${from.serverId}: rate-limited`)
      throw refusal(HttpError, 429, 'rate-limited', 'Too many messages to this server: try again later')
    }

    const signals = detectInjection(payload.text).signals.map(s => s.code)
    await store.append(from.serverId, from.displayName, {
      id: payload.id,
      dir: 'in',
      text,
      at: new Date().toISOString(),
      ...(sentAt && { sentAt }),
      transport,
      verified: from.verified,
      ...(signals.length && { signals })
    })
    log.info(`Message ${payload.id} from ${from.serverId} via ${transport}${signals.length ? ` (signals ${signals.join(',')})` : ''}`)
    notify(from.serverId)
    return { received: true }
  }

  // Sends a kept outbound message and records the outcome on it; a send that throws (the plugin unloading,
  // say) fails the message now instead of leaving it "sending"
  const deliver = async (serverId, message) => {
    const result = await Promise.resolve()
      .then(() => federation.send(serverId, KIND, { id: message.id, text: message.text }))
      .catch((err) => ({ ok: false, transport: null, code: typeof err?.code === 'string' ? err.code : 'failed', error: err?.message || 'The message could not be sent' }))
    return store.updateMessage(serverId, message.id, (m) => {
      m.status = result.ok ? 'sent' : 'failed'
      m.transport = result.transport || null
      m.deliveredAt = result.ok ? new Date().toISOString() : undefined
      m.code = result.ok ? undefined : result.code
      m.error = result.ok ? undefined : String(result.error || '').slice(0, 200)
    })
  }

  /** Keep the owner's message for `peer` (already allowed by the caller) and send it */
  const send = async (peer, text) => {
    const message = { id: newMessageId(), dir: 'out', text, at: new Date().toISOString(), status: 'sending' }
    await store.append(peer.serverId, peer.displayName, message)
    return deliver(peer.serverId, message)
  }

  /** Send a failed outbound message again, with the same id (the peer keeps it once) */
  const retry = async (serverId, id) => {
    const message = await store.updateMessage(serverId, id, (m) => {
      // A message left "sending" by a restart counts as failed once the send would have timed out
      const stuck = m.status === 'sending' && Date.now() - Date.parse(m.at) > STUCK_MS
      if (m.dir !== 'out' || !(m.status === 'failed' || stuck)) throw refusal(HttpError, 409, 'not-failed', 'Only a message that failed can be sent again')
      m.status = 'sending'
    })
    return deliver(serverId, message)
  }

  return { receive, send, retry }
}

module.exports = { createChat, KIND }
