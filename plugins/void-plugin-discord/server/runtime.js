// Wires the presence core to its stores, the guardian's AI, the sender and the gateway, and runs it as the
// plugin's worker. Files in the plugin data directory:
//   settings.json  operator settings (settings.js)      state.json    rate buckets and channel activity
//   archive.jsonl  event archive (codes and ids)        trust.json    trust tiers and block fingerprints
// The bot token is the named secret DISCORD_BOT_TOKEN; it is read when connecting and never stored here.
const crypto = require('crypto')
const { normalizeSettings, applyPatch } = require('./settings')
const { createRateStore } = require('./rate-store')
const { createArchive } = require('./archive')
const { createGateway } = require('./gateway')
const { createPresence, postureFor } = require('./presence')

const TOKEN_SECRET = 'DISCORD_BOT_TOKEN'
const TICK_MS = 60_000

const tokenKey = (token) => (token ? crypto.createHash('sha256').update(token).digest('hex') : '')

/**
 * dataDir, mountPath and lib come from the plugin ctx; ai is ctx.services.ai, secrets ctx.services.secrets,
 * notify ctx.services.notify, log ctx.log. WebSocket, fetch, now, random and tickMs are injectable for tests.
 */
async function createRuntime ({
  dataDir, mountPath, lib, ai, secrets, notify, log,
  WebSocket = globalThis.WebSocket, fetch = globalThis.fetch, now = Date.now, random = Math.random, tickMs = TICK_MS
}) {
  const settingsFile = lib.resolveInside(dataDir, 'settings.json')
  const stored = await lib.readJson(settingsFile, {}).catch((err) => {
    log.warn(`⚠️ settings.json is unreadable (${err.code || err.name}); using the safe defaults until it is saved again`)
    return {}
  })
  let settings = normalizeSettings(stored)

  const store = await createRateStore({
    file: lib.resolveInside(dataDir, 'state.json'),
    readJson: lib.readJson,
    writeJsonAtomic: lib.writeJsonAtomic,
    now,
    limits: () => settings.rateLimits,
    log: log.warn
  })
  const archive = createArchive({ dir: dataDir, now, log: log.warn })
  const { createTrustStore, createSender, createSafetyLog, fingerprint, normalizeText } = lib.agentSafety
  const { trust, operator } = createTrustStore({ file: 'trust.json', now: () => new Date(now()) })

  let running = false
  let fail = () => {}
  let tickTimer = null
  let activeKey = null
  let sender = null
  let senderDryRun = null

  // A message that throws past the presence core's own handling is a bug: crash the worker so the
  // supervisor restarts it (and gives up, notifying the owner, if it keeps happening).
  const gateway = createGateway({
    WebSocket,
    fetch,
    now,
    random,
    onMessage: (message) => presence.handleMessage(message).catch(err => fail(err)),
    log: log.warn
  })

  // Dry run builds a sender that is never given the real send (agent-safety createSender).
  const useSender = () => {
    if (sender && senderDryRun === settings.dryRun) return
    sender = createSender({ dryRun: settings.dryRun, send: (message) => gateway.send(message), now: () => new Date(now()) })
    senderDryRun = settings.dryRun
  }
  useSender()

  const presence = createPresence({
    clock: { now },
    random,
    ai: { generate: ai.generate, persona: async (templateId, values) => ai.templates.render(templateId, values) },
    send: (message) => sender.send(message),
    store,
    archive,
    trust: {
      get: trust.get,
      recordInteraction: trust.recordInteraction,
      isBlocked: trust.isBlocked,
      // Restricting, never raising: a repeated spam shape joins the operator's block list
      blockSpam: (text) => operator.blockText(text, { kind: 'shape', note: 'auto: repeated spam' })
    },
    policy: { enforce: (text) => ai.enforce(text, { surface: 'discord', tier: 'medium' }) },
    log: createSafetyLog({ write: (line) => log.info(line) }),
    notify: notify ? (note) => notify({ ...note, link: mountPath }) : undefined,
    lib: { wrapUntrusted: lib.wrapUntrusted, detectInjection: lib.detectInjection, parseJson: lib.parseJsonFromModel, fingerprint, normalizeText },
    identity: () => {
      const status = gateway.status()
      return status.state === 'connected' ? status.user : null
    },
    settings: () => settings
  })

  // Connects, reconnects or disconnects to match the settings and the stored token.
  const apply = async () => {
    useSender()
    if (!running) return
    const token = settings.enabled ? await secrets.get(TOKEN_SECRET) : null
    const key = settings.enabled ? tokenKey(token) : 'disabled'
    const live = ['connected', 'connecting', 'reconnecting'].includes(gateway.status().state)
    if (key === activeKey && (live || !token)) return
    activeKey = key
    if (!settings.enabled) return gateway.disconnect()
    gateway.connect(token || '')
  }

  const scheduleTick = () => {
    tickTimer = setTimeout(() => {
      presence.tick()
        .catch(err => fail(err))
        .finally(() => { if (running) scheduleTick() })
    }, tickMs)
    tickTimer.unref?.()
  }

  const start = async (workerCtx) => {
    fail = workerCtx.fail
    running = true
    activeKey = null
    await apply()
    scheduleTick()
  }

  const stop = async () => {
    running = false
    clearTimeout(tickTimer)
    tickTimer = null
    activeKey = null
    gateway.disconnect()
    await store.flush()
  }

  const connection = () => {
    if (!running) return { state: 'stopped', code: 'worker_not_running', user: null }
    if (!settings.enabled) return { state: 'disconnected', code: 'disabled', user: null }
    const { state, code, user } = gateway.status()
    return { state, code, user }
  }

  /** { value, changed } or { error }; saves and applies a valid patch. */
  const updateSettings = async (patch) => {
    const result = applyPatch(settings, patch)
    if (result.error) return result
    await lib.writeJsonAtomic(settingsFile, { version: 1, ...result.value }, { mode: 0o600 })
    settings = result.value
    await apply()
    return result
  }

  const setToken = async (token) => {
    await secrets.set(TOKEN_SECRET, token, { description: 'Discord bot token for the presence plugin' })
    await apply()
  }

  const deleteToken = async () => {
    const removed = await secrets.delete(TOKEN_SECRET)
    await apply()
    return removed
  }

  const tokenSet = async () => (await secrets.list()).some(m => m.name === TOKEN_SECRET)

  // A live-code session opened (bus event livecode.session-opened): one short line in the announce channel, when
  // the operator turned announcements on and that channel is allowlisted. Through the output policy and the
  // sender, so dry run keeps it in the outbox. Archived by code like every other outbound message.
  const announceSession = async ({ title }) => {
    const { announce } = settings
    const channelId = announce.channelId
    const skip = (code) => archive.append({ code, channelId: channelId || null })
    if (!announce.livecode) return skip('announce.skip.off')
    if (!running || !settings.enabled) return skip('announce.skip.stopped')
    if (!settings.channels.includes(channelId)) return skip('announce.skip.not-allowlisted')
    const draft = `🔴 Live coding now: ${String(title).replace(/\s+/g, ' ').trim().slice(0, 80)}`
    const enforced = await ai.enforce(draft, { surface: 'discord', tier: 'medium' })
    if (!enforced.passed) return archive.append({ code: 'announce.withheld', channelId, outcome: enforced.outcome })
    useSender()
    const sent = await Promise.resolve().then(() => sender.send({ channelId, content: enforced.text }))
      .then(result => ({ result }), err => ({ error: err?.code || 'error' }))
    if (sent.error) return archive.append({ code: 'announce.error', channelId, reason: sent.error })
    return archive.append({
      code: 'announce.sent',
      channelId,
      replyLength: enforced.text.length,
      replyHash: crypto.createHash('sha256').update(enforced.text).digest('hex').slice(0, 16),
      dryRun: Boolean(sent.result?.dryRun),
      ...(settings.storeText && { replyText: enforced.text })
    })
  }

  // Everyone seen in the allowlisted channels, plus anyone the operator gave a tier, newest first.
  const people = async () => {
    const seen = store.people()
    const records = await trust.list()
    const ids = [...new Set([...Object.keys(seen), ...Object.keys(records)])]
    return ids.map((id) => {
      const record = records[id] || null
      const tier = record?.tier || 'unknown'
      return {
        id,
        tier,
        note: record?.note || '',
        setBy: record?.setBy || null,
        posture: tier === 'blocked' ? null : postureFor(tier, record?.history),
        good: record?.history?.good || 0,
        bad: record?.history?.bad || 0,
        messages: seen[id]?.messages || 0,
        lastSeenAt: seen[id]?.lastSeenAt ?? null,
        lastReplyAt: seen[id]?.lastReplyAt ?? null
      }
    }).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))
  }

  return {
    dataDir,
    start,
    stop,
    connection,
    settings: () => settings,
    updateSettings,
    setToken,
    deleteToken,
    tokenSet,
    rate: () => store.snapshot(),
    outbox: () => sender.outbox(),
    clearOutbox: () => sender.clear(),
    archive,
    people,
    setPerson: (id, { tier, note = '' }) => operator.setTier(id, tier, { note }),
    blocks: () => operator.listBlocks(),
    unblock: (hash) => operator.unblockText(hash),
    announceSession
  }
}

module.exports = { createRuntime, TOKEN_SECRET }
