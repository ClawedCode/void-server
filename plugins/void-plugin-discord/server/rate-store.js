// Rate limits and channel activity that survive a restart (data/void-plugin-discord/state.json, 0600,
// written atomically after every change):
//
//   { version: 1,
//     buckets:  { global: { tokens, updatedAt }, channels: { [channelId]: { tokens, updatedAt } } },
//     channels: { [channelId]: { lastHumanAt, lastBotAt, botTimes: [ms] } },     botTimes: the last 24 h
//     people:   { [userId]: { firstSeenAt, lastSeenAt, messages, lastReplyAt } } }  at most MAX_PEOPLE
//
// Token buckets: each reply or unprompted message takes one token from its channel's bucket and one from
// the global bucket, or neither. Buckets refill continuously at refillPerMinute up to capacity.
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_PEOPLE = 1000

const refill = (bucket, rule, now) => {
  if (!bucket) return { tokens: rule.capacity, updatedAt: now }
  const elapsedMin = Math.max(0, now - bucket.updatedAt) / 60_000
  return { tokens: Math.min(rule.capacity, bucket.tokens + elapsedMin * rule.refillPerMinute), updatedAt: now }
}

const emptyState = () => ({ version: 1, buckets: { global: null, channels: {} }, channels: {}, people: {} })

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

const normalize = (raw) => ({
  version: 1,
  buckets: {
    global: isPlainObject(raw?.buckets?.global) ? raw.buckets.global : null,
    channels: isPlainObject(raw?.buckets?.channels) ? raw.buckets.channels : {}
  },
  channels: isPlainObject(raw?.channels) ? raw.channels : {},
  people: isPlainObject(raw?.people) ? raw.people : {}
})

/**
 * file: state.json; readJson / writeJsonAtomic from ctx.lib; now() in ms; limits() the current
 * settings.rateLimits. Resolves once the stored state is loaded.
 */
async function createRateStore ({ file, readJson, writeJsonAtomic, now = Date.now, limits, log = () => {} }) {
  const loaded = await readJson(file, emptyState()).catch((err) => {
    log(`⚠️ Rate state unreadable (${err.code || err.name}); starting fresh`)
    return emptyState()
  })
  const state = normalize(loaded)
  let saving = Promise.resolve()

  const persist = () => {
    const snapshot = JSON.parse(JSON.stringify(state))
    saving = saving.then(() => writeJsonAtomic(file, snapshot, { mode: 0o600 }))
      .catch(err => log(`⚠️ Rate state not saved (${err.code || err.name})`))
    return saving
  }

  const channelOf = (id) => {
    state.channels[id] = { lastHumanAt: null, lastBotAt: null, botTimes: [], ...state.channels[id] }
    return state.channels[id]
  }

  const take = async (channelId) => {
    const t = now()
    const rules = limits()
    const channel = refill(state.buckets.channels[channelId], rules.channel, t)
    const global = refill(state.buckets.global, rules.global, t)
    const ok = channel.tokens >= 1 && global.tokens >= 1
    state.buckets.channels[channelId] = ok ? { ...channel, tokens: channel.tokens - 1 } : channel
    state.buckets.global = ok ? { ...global, tokens: global.tokens - 1 } : global
    await persist()
    return ok
  }

  const prunePeople = () => {
    const ids = Object.keys(state.people)
    if (ids.length <= MAX_PEOPLE) return
    ids.sort((a, b) => state.people[a].lastSeenAt - state.people[b].lastSeenAt)
      .slice(0, ids.length - MAX_PEOPLE)
      .forEach(id => { delete state.people[id] })
  }

  const noteHuman = (channelId, userId) => {
    const t = now()
    channelOf(channelId).lastHumanAt = t
    const person = state.people[userId] || { firstSeenAt: t, lastSeenAt: t, messages: 0, lastReplyAt: null }
    state.people[userId] = { ...person, lastSeenAt: t, messages: person.messages + 1 }
    prunePeople()
    return persist()
  }

  const noteBot = (channelId, { userId } = {}) => {
    const t = now()
    const channel = channelOf(channelId)
    channel.lastBotAt = t
    channel.botTimes = [...channel.botTimes.filter(at => t - at < DAY_MS), t]
    if (userId && state.people[userId]) state.people[userId].lastReplyAt = t
    return persist()
  }

  const activity = (channelId) => ({ lastHumanAt: null, lastBotAt: null, botTimes: [], ...state.channels[channelId] })
  const botMessagesSince = (channelId, since) => activity(channelId).botTimes.filter(at => at >= since && now() - at < DAY_MS).length
  const lastReplyTo = (userId) => state.people[userId]?.lastReplyAt ?? null
  const people = () => JSON.parse(JSON.stringify(state.people))

  const snapshot = () => {
    const t = now()
    const rules = limits()
    const show = (bucket, rule) => ({ tokens: Math.floor(refill(bucket, rule, t).tokens * 100) / 100, ...rule })
    return {
      global: show(state.buckets.global, rules.global),
      channels: Object.fromEntries(Object.entries(state.buckets.channels).map(([id, b]) => [id, show(b, rules.channel)]))
    }
  }

  return { take, noteHuman, noteBot, activity, botMessagesSince, lastReplyTo, people, snapshot, flush: () => saving }
}

module.exports = { refill, createRateStore, DAY_MS }
