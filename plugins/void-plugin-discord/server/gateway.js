// Minimal Discord gateway client (API v10, JSON encoding) over the WHATWG WebSocket that Node ships
// globally, plus the one REST call the bot needs (post a message). It is a thin adapter: it turns
// MESSAGE_CREATE events into plain message objects for onMessage and never logs, archives or decides
// anything about them. No token, no connection: connect('') only records the reason.
//
// Intents: GUILDS, GUILD_MESSAGES and MESSAGE_CONTENT (to see a name at the start of a message). Direct
// messages are not requested, so they never arrive.
const GATEWAY_URL = 'wss://gateway.discord.gg'
const QUERY = '/?v=10&encoding=json'
const API_BASE = 'https://discord.com/api/v10'

// The resume URL arrives in READY; only a plain wss:// URL on a discord.gg host is used, so the token is never
// sent anywhere else. Anything else falls back to GATEWAY_URL.
const discordGatewayUrl = (value) => {
  if (typeof value !== 'string' || !URL.canParse(value)) return null
  const url = new URL(value)
  const hostOk = url.hostname === 'discord.gg' || url.hostname.endsWith('.discord.gg')
  return url.protocol === 'wss:' && hostOk && !url.username && !url.password && !url.port ? `wss://${url.hostname}` : null
}
const INTENTS = (1 << 0) | (1 << 9) | (1 << 15)
const { SNOWFLAKE } = require('./settings')
const USER_AGENT = 'DiscordBot (presence-plugin, 1.0)'
const BACKOFF = { baseMs: 1000, maxMs: 60_000 }
// Close codes after which reconnecting cannot help
const FATAL_CLOSE = { 4004: 'auth_failed', 4010: 'invalid_shard', 4011: 'sharding_required', 4012: 'invalid_api_version', 4013: 'invalid_intents', 4014: 'disallowed_intents' }

const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6, RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11 }

const codeError = (code, message) => Object.assign(new Error(message), { code })

/** The fields the presence core uses from a MESSAGE_CREATE payload. */
const normalizeMessage = (d = {}) => ({
  id: typeof d.id === 'string' ? d.id : null,
  channelId: typeof d.channel_id === 'string' ? d.channel_id : null,
  guildId: typeof d.guild_id === 'string' ? d.guild_id : null,
  authorId: typeof d.author?.id === 'string' ? d.author.id : null,
  authorIsBot: Boolean(d.author?.bot || d.webhook_id),
  content: typeof d.content === 'string' ? d.content : '',
  mentions: Array.isArray(d.mentions) ? d.mentions.map(m => m?.id).filter(id => typeof id === 'string') : [],
  replyToAuthorId: typeof d.referenced_message?.author?.id === 'string' ? d.referenced_message.author.id : null
})

const realTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) }

function createGateway ({
  WebSocket = globalThis.WebSocket,
  fetch = globalThis.fetch,
  timers = realTimers,
  random = Math.random,
  now = Date.now,
  onMessage,
  onStatus = () => {},
  log = () => {}
}) {
  let token = null
  let socket = null
  let stopped = true
  let heartbeatTimer = null
  let reconnectTimer = null
  let awaitingAck = false
  let seq = null
  let session = null // { id, resumeUrl }
  let attempts = 0
  let state = { state: 'disconnected', code: null, user: null, since: now() }

  const setState = (next, code = null, user = state.user) => {
    state = { state: next, code, user, since: now() }
    onStatus(status())
  }
  const status = () => ({ ...state, user: state.user && { ...state.user } })

  const clearTimers = () => {
    if (heartbeatTimer !== null) timers.clearTimeout(heartbeatTimer)
    if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer)
    heartbeatTimer = null
    reconnectTimer = null
  }

  const sendPayload = (ws, op, d) => ws.send(JSON.stringify({ op, d }))

  const beat = (ws, intervalMs) => {
    heartbeatTimer = timers.setTimeout(() => {
      heartbeatTimer = null
      if (ws !== socket) return
      if (awaitingAck) {
        // No ACK since the last beat: a zombie connection. Close and resume.
        ws.close(4000)
        return
      }
      awaitingAck = true
      sendPayload(ws, OP.HEARTBEAT, seq)
      beat(ws, intervalMs)
    }, intervalMs)
  }

  const scheduleReconnect = () => {
    const delay = Math.min(BACKOFF.baseMs * 2 ** attempts, BACKOFF.maxMs)
    attempts += 1
    setState('reconnecting')
    reconnectTimer = timers.setTimeout(() => {
      reconnectTimer = null
      open()
    }, delay)
  }

  const handlePayload = (ws, payload) => {
    if (typeof payload?.s === 'number') seq = payload.s
    switch (payload?.op) {
      case OP.HELLO: {
        const interval = Number(payload.d?.heartbeat_interval) || 41_250
        awaitingAck = false
        heartbeatTimer = timers.setTimeout(() => {
          heartbeatTimer = null
          if (ws !== socket) return
          awaitingAck = true
          sendPayload(ws, OP.HEARTBEAT, seq)
          beat(ws, interval)
        }, Math.floor(interval * random()))
        if (session) sendPayload(ws, OP.RESUME, { token, session_id: session.id, seq })
        else sendPayload(ws, OP.IDENTIFY, { token, intents: INTENTS, properties: { os: process.platform, browser: 'presence-plugin', device: 'presence-plugin' } })
        return
      }
      case OP.HEARTBEAT:
        sendPayload(ws, OP.HEARTBEAT, seq)
        return
      case OP.HEARTBEAT_ACK:
        awaitingAck = false
        return
      case OP.RECONNECT:
        ws.close(4000)
        return
      case OP.INVALID_SESSION:
        if (payload.d !== true) { session = null; seq = null }
        ws.close(4000)
        return
      case OP.DISPATCH:
        return handleDispatch(payload.t, payload.d)
      default:
    }
  }

  const handleDispatch = (type, d) => {
    if (type === 'READY') {
      session = { id: d?.session_id, resumeUrl: discordGatewayUrl(d?.resume_gateway_url) }
      attempts = 0
      setState('connected', null, { id: String(d?.user?.id || ''), name: String(d?.user?.username || '') })
    } else if (type === 'RESUMED') {
      attempts = 0
      setState('connected')
    } else if (type === 'MESSAGE_CREATE') {
      Promise.resolve()
        .then(() => onMessage(normalizeMessage(d)))
        .catch(err => log(`⚠️ Message handling failed (${err?.code || err?.name || 'error'})`))
    }
  }

  const parse = (data) => {
    try {
      return JSON.parse(typeof data === 'string' ? data : String(data))
    } catch {
      return null
    }
  }

  function open () {
    const base = session?.resumeUrl || GATEWAY_URL
    const ws = new WebSocket(`${base.replace(/\/+$/, '')}${QUERY}`)
    socket = ws
    if (state.state !== 'reconnecting') setState('connecting')
    ws.addEventListener('message', (event) => { if (ws === socket) handlePayload(ws, parse(event.data)) })
    ws.addEventListener('error', () => {})
    ws.addEventListener('close', (event) => {
      if (ws !== socket) return
      socket = null
      clearTimers()
      if (stopped) return
      const fatal = FATAL_CLOSE[event?.code]
      if (fatal) {
        session = null
        setState('failed', fatal, null)
        return
      }
      scheduleReconnect()
    })
  }

  const connect = (botToken) => {
    disconnect()
    if (!botToken) return setState('disconnected', 'no_token', null)
    if (typeof WebSocket !== 'function') return setState('failed', 'websocket_unavailable', null)
    token = botToken
    stopped = false
    attempts = 0
    session = null
    seq = null
    open()
  }

  const disconnect = () => {
    stopped = true
    clearTimers()
    const ws = socket
    socket = null
    token = null
    if (ws) ws.close(1000)
    if (state.state !== 'disconnected' || state.user) setState('disconnected', null, null)
  }

  /** POST a message; resolves { sent: true } or rejects with a coded error (never the token). */
  const send = async ({ channelId, content, replyTo }) => {
    if (typeof channelId !== 'string' || !SNOWFLAKE.test(channelId)) throw codeError('bad_channel', 'invalid channel id')
    if (!token) throw codeError('no_token', 'not connected')
    const body = {
      content,
      allowed_mentions: { parse: [], replied_user: false },
      ...(typeof replyTo === 'string' && SNOWFLAKE.test(replyTo) && { message_reference: { message_id: replyTo, fail_if_not_exists: false } })
    }
    const res = await fetch(`${API_BASE}/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify(body)
    }).catch(() => { throw codeError('network', 'request failed') })
    if (!res.ok) throw codeError(`http_${res.status}`, `Discord answered ${res.status}`)
    return { sent: true }
  }

  return { connect, disconnect, status, send }
}

module.exports = { createGateway, normalizeMessage, INTENTS, GATEWAY_URL }
