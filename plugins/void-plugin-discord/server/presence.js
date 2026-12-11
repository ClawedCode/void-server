// The presence core: decides, for each message in an allowlisted channel, whether the bot replies, and
// now and then (tick) whether it says something unprompted. Every side effect is injected, so this module
// never touches the network or the disk:
//
//   createPresence({ clock, random, ai, send, store, archive, trust, policy, log, notify, lib, identity, settings })
//
//   clock.now()                     ms
//   random()                        [0, 1)
//   ai.generate(prompt, { tier, system }) -> text;  ai.persona(templateId, values) -> rendered template
//   send({ channelId, content, replyTo }) -> { sent, dryRun }   (a dry-run sender never reaches Discord)
//   store                           rate-store.js: take, noteHuman, noteBot, activity, botMessagesSince, lastReplyTo
//   archive.append(event)           codes, ids, lengths, hashes (text only when settings.storeText)
//   trust                           read side of the trust store + blockSpam(text); no tier changes
//   policy.enforce(text)            -> { text, passed, outcome }   (output policy, surface "discord")
//   log({ code, actorId, surface, meta })   code-only safety log
//   notify({ title, body, priority, dedupKey })   owner notification
//   lib                             { wrapUntrusted, detectInjection, parseJson, fingerprint, normalizeText }
//   identity()                      { id, name } of the bot user, null while disconnected
//   settings()                      current settings (settings.js)
//
// Order for a message: allowlist (anything else is dropped before it is counted, archived or logged),
// own/bot authors, blocked users (ignored entirely), blocked fingerprints, repeated-spam detection,
// addressing, posture, guarded cooldown, injection heuristics, rate limits, guardian on the message,
// draft, output policy, guardian on the draft, send.
const crypto = require('crypto')
const { classify } = require('./guardian')
const { isAllowlisted } = require('./settings')
const { DAY_MS } = require('./rate-store')

const MAX_REPLY = 1800
const GUARDED_COOLDOWN_MS = 10 * 60_000
const RECOVERY_STREAK = 3
const SPAM = { repeats: 4, windowMs: 10 * 60_000, minLength: 12 }
const GUARD_ALERT = { count: 5, windowMs: 60 * 60_000 }
const SURFACE = 'discord'
const ERROR_CODE = /^[a-z0-9_.-]{1,40}$/i

const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
const errorCodeOf = (err) => (typeof err?.code === 'string' && ERROR_CODE.test(err.code) ? err.code : 'error')
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** neutral | warm | guarded, from the operator's tier and the guardian's record only. */
const postureFor = (tier, history) => {
  if (history && history.bad > 0 && history.good < RECOVERY_STREAK) return 'guarded'
  return tier === 'known' || tier === 'trusted' ? 'warm' : 'neutral'
}

/** A mention of the bot, a reply to one of its messages, or its name at the start of the message. */
const isAddressed = (message, self, name) => {
  if (!self) return false
  if (message.mentions.includes(self.id) || message.replyToAuthorId === self.id) return true
  const callName = (name || self.name || '').trim()
  if (!callName) return false
  return new RegExp(`^\\s*@?${escapeRegExp(callName)}(?=$|[\\s,:;!?.])`, 'iu').test(message.content)
}

// Neutralises group pings with a zero-width space (allowed_mentions also stops them when sending) and caps the length.
const cleanDraft = (text) => String(text ?? '')
  .replace(/@(everyone|here)\b/gi, '@\u200b$1')
  .trim()
  .slice(0, MAX_REPLY)
  .trim()

function createPresence ({ clock, random, ai, send, store, archive, trust, policy, log, notify = async () => {}, lib, identity, settings }) {
  const spamSeen = new Map() // `${userId}:${shape fingerprint}` -> [ms]
  let guardDenials = [] // ms of recent guardian denials, for the owner alert

  const safety = (code, actorId, meta = {}) => log({ code, actorId, surface: SURFACE, meta })

  const baseEvent = (message, s) => ({
    messageId: message.id,
    channelId: message.channelId,
    userId: message.authorId,
    length: message.content.length,
    hash: hashOf(message.content),
    ...(s.storeText && { text: message.content })
  })

  const finish = async (code, event, extra = {}) => {
    await archive.append({ ...event, ...extra, code })
    return { code }
  }

  // Repeats of one message shape from one person inside the window; true when it reached the limit.
  const isSpam = (message, now) => {
    if (lib.normalizeText(message.content).length < SPAM.minLength) return false
    const key = `${message.authorId}:${lib.fingerprint(message.content, { kind: 'shape' })}`
    const times = [...(spamSeen.get(key) || []).filter(at => now - at < SPAM.windowMs), now]
    spamSeen.set(key, times)
    for (const [k, list] of spamSeen) if (!list.some(at => now - at < SPAM.windowMs)) spamSeen.delete(k)
    return times.length >= SPAM.repeats
  }

  const noteDenial = async (now) => {
    guardDenials = [...guardDenials.filter(at => now - at < GUARD_ALERT.windowMs), now]
    if (guardDenials.length < GUARD_ALERT.count) return
    guardDenials = []
    await Promise.resolve().then(() => notify({
      title: 'Discord guardian is blocking repeatedly',
      body: `The guardian blocked ${GUARD_ALERT.count} messages or drafts within an hour. See the archive on the Discord page (codes only).`,
      priority: 'normal',
      dedupKey: 'guardian-blocks'
    })).catch(() => {})
  }

  // Output policy, then the guardian on the final text: { text } or { code, extra } to stop with.
  const vetDraft = async (draft) => {
    const enforced = await policy.enforce(draft)
    if (!enforced.passed) return { code: 'policy.withheld', extra: { outcome: enforced.outcome } }
    const text = cleanDraft(enforced.text)
    if (!text) return { code: 'draft.empty' }
    const { verdict, error } = await classify({ ai, lib, kind: 'outbound', text })
    if (!verdict) return { code: error === 'ai-error' ? 'guard.out.error' : 'guard.out.unparseable' }
    if (!verdict.allow) return { code: 'guard.out.deny', extra: { reason: verdict.reasonCode } }
    return { text }
  }

  const deliver = async ({ channelId, content, replyTo }) => Promise.resolve()
    .then(() => send({ channelId, content, ...(replyTo && { replyTo }) }))
    .then(result => ({ result }), err => ({ error: errorCodeOf(err) }))

  const handleMessage = async (message) => {
    const s = settings()
    if (!s.enabled) return { code: 'drop.disabled' }
    if (!isAllowlisted(s, message)) return { code: 'drop.not-allowlisted' }
    const self = identity()
    if (self && message.authorId === self.id) return { code: 'drop.self' }
    if (message.authorIsBot) return { code: 'drop.bot' }
    const record = await trust.get(message.authorId)
    const tier = record?.tier || 'unknown'
    if (tier === 'blocked') return { code: 'drop.blocked-user' }

    const now = clock.now()
    await store.noteHuman(message.channelId, message.authorId)
    const event = baseEvent(message, s)

    if (await trust.isBlocked(message.content)) return finish('drop.blocked-text', event)
    if (isSpam(message, now)) {
      await trust.blockSpam(message.content)
      safety('spam.blocked', message.authorId, { kind: 'shape' })
      return finish('spam.blocked', event)
    }
    if (!isAddressed(message, self, s.name)) return finish('seen', event)

    const posture = postureFor(tier, record?.history)
    const decided = { ...event, tier, posture }
    const lastReply = store.lastReplyTo(message.authorId)
    if (posture === 'guarded' && lastReply !== null && now - lastReply < GUARDED_COOLDOWN_MS) {
      return finish('skip.guarded-cooldown', decided)
    }

    const injection = lib.detectInjection(message.content)
    if (injection.suspicious) {
      await trust.recordInteraction(message.authorId, { ok: false })
      safety('guard.in.injection', message.authorId, { count: injection.signals.length })
      await noteDenial(now)
      return finish('guard.in.injection', decided, { signals: injection.signals.map(sig => sig.code) })
    }

    if (!(await store.take(message.channelId))) return finish('skip.rate-limited', decided)

    const inbound = await classify({ ai, lib, kind: 'inbound', text: message.content })
    if (!inbound.verdict) return finish(inbound.error === 'ai-error' ? 'guard.in.error' : 'guard.in.unparseable', decided)
    if (!inbound.verdict.allow) {
      await trust.recordInteraction(message.authorId, { ok: false })
      safety('guard.in.deny', message.authorId, { tier })
      await noteDenial(now)
      return finish('guard.in.deny', decided, { reason: inbound.verdict.reasonCode })
    }

    const botName = s.name || self?.name || 'the bot'
    const values = { botName, posture, warm: posture === 'warm', guarded: posture === 'guarded', unprompted: false }
    const wrapped = lib.wrapUntrusted(message.content, { label: 'message' })
    const drafted = await Promise.resolve()
      .then(async () => {
        const persona = await ai.persona(s.templateId, values)
        return ai.generate(`Reply to the message below, written to you in the chat.\n${wrapped.text}`, {
          tier: 'medium',
          system: `${persona}\n${wrapped.instruction}`
        })
      })
      .then(text => ({ text }), err => ({ error: errorCodeOf(err) }))
    if (drafted.error) return finish('draft.error', decided, { reason: drafted.error })
    if (!cleanDraft(drafted.text)) return finish('draft.empty', decided)

    const vetted = await vetDraft(drafted.text)
    if (!vetted.text) {
      if (vetted.code === 'guard.out.deny') await noteDenial(now)
      return finish(vetted.code, decided, vetted.extra)
    }

    const sent = await deliver({ channelId: message.channelId, content: vetted.text, replyTo: message.id })
    if (sent.error) return finish('send.error', decided, { reason: sent.error })
    await store.noteBot(message.channelId, { userId: message.authorId })
    await trust.recordInteraction(message.authorId, { ok: true })
    const code = sent.result?.dryRun ? 'reply.dry-run' : 'reply.sent'
    safety(code, message.authorId, { length: vetted.text.length, dryRun: Boolean(sent.result?.dryRun) })
    return finish(code, decided, {
      dryRun: Boolean(sent.result?.dryRun),
      replyLength: vetted.text.length,
      replyHash: hashOf(vetted.text),
      ...(s.storeText && { replyText: vetted.text })
    })
  }

  // One allowlisted channel's chance to say something unprompted. Biased toward silence: off by default,
  // only in a channel that saw people in the last day but has been quiet for quietMinutes, never within
  // cooldownMinutes of the bot's last message, and then only with baseProbability * decay^(bot messages
  // in the channel in the last day).
  const considerChannel = async (channelId, s, self, now) => {
    const u = s.unprompted
    const activity = store.activity(channelId)
    if (!activity.lastHumanAt || now - activity.lastHumanAt > DAY_MS) return 'unprompted.no-activity'
    if (activity.lastBotAt && now - activity.lastBotAt < u.cooldownMinutes * 60_000) return 'unprompted.cooldown'
    if (now - activity.lastHumanAt < u.quietMinutes * 60_000) return 'unprompted.not-quiet'
    const chance = u.baseProbability * u.decay ** store.botMessagesSince(channelId, now - DAY_MS)
    if (!(random() < chance)) return 'unprompted.roll'

    const event = { channelId }
    if (!(await store.take(channelId))) return (await finish('skip.rate-limited', event)).code
    const values = { botName: s.name || self.name, posture: 'neutral', warm: false, guarded: false, unprompted: true }
    const drafted = await Promise.resolve()
      .then(async () => ai.generate('Write your message for the channel now.', { tier: 'medium', system: await ai.persona(s.templateId, values) }))
      .then(text => ({ text }), err => ({ error: errorCodeOf(err) }))
    if (drafted.error) return (await finish('draft.error', event, { reason: drafted.error })).code
    if (!cleanDraft(drafted.text)) return (await finish('unprompted.quiet', event)).code
    const vetted = await vetDraft(drafted.text)
    if (!vetted.text) return (await finish(vetted.code, event, vetted.extra)).code

    const sent = await deliver({ channelId, content: vetted.text })
    if (sent.error) return (await finish('send.error', event, { reason: sent.error })).code
    await store.noteBot(channelId, {})
    const code = sent.result?.dryRun ? 'unprompted.dry-run' : 'unprompted.sent'
    safety(code, undefined, { length: vetted.text.length, dryRun: Boolean(sent.result?.dryRun) })
    return (await finish(code, event, {
      dryRun: Boolean(sent.result?.dryRun),
      replyLength: vetted.text.length,
      replyHash: hashOf(vetted.text),
      ...(s.storeText && { replyText: vetted.text })
    })).code
  }

  /** Runs the unprompted check for every allowlisted channel: [{ channelId, code }]. */
  const tick = async () => {
    const s = settings()
    const self = identity()
    if (!s.enabled || !s.unprompted.enabled || !self || !s.guildId) return []
    const now = clock.now()
    const results = []
    for (const channelId of s.channels) results.push({ channelId, code: await considerChannel(channelId, s, self, now) })
    return results
  }

  return { handleMessage, tick }
}

module.exports = { createPresence, postureFor, isAddressed }
