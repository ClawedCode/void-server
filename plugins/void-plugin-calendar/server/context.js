// Upcoming events offered to chat (chatContext capability), the owner's own and their subscriptions': the next 7
// days in the owner's zone, at most 8 events, titles and times only (never notes), and only when the message is about
// time or names an upcoming event, so a chat about something else is not handed the owner's schedule. The server
// wraps the block as untrusted plugin data within the shared budget; the owner can switch it off on Plugins ›
// Connections. Imported and subscribed events whose text showed prompt-injection signals are left out (a flagged
// series before it is expanded, a flagged changed occurrence after).
// Repeating events count once per occurrence in the window; the soonest MAX_OCCURRENCES are kept, and expanding them
// walks at most MAX_PERIODS rule periods in all.
const time = require('./time')
const { whenLabel, startsAt } = require('./events')
const { occurrencesIn, budgetOf } = require('./recurrence')

const WINDOW_DAYS = 7
const MAX_EVENTS = 8
const MAX_OCCURRENCES = 500
const MAX_PERIODS = 20_000
const MAX_TOKENS = 200
const TIME_WORDS = /\b(?:today|tonight|tomorrow|yesterday|week|weekend|month|calendar|schedule[ds]?|agenda|appointments?|meetings?|events?|plans?|planned|busy|free|available|when|deadlines?|due|remind(?:er)?|soon|upcoming|next|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i
const CLOCK = /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2}:\d{2}\b/i

const words = (text) => new Set(String(text).toLowerCase().match(/\p{L}{4,}/gu) || [])

/** The events and occurrences overlapping the next WINDOW_DAYS, soonest first, without flagged imports */
const upcoming = (events, { zone, now }) =>
  occurrencesIn(events.filter(e => !e.signals?.length), { from: now, to: now + WINDOW_DAYS * time.DAY_MS, zone, limit: MAX_OCCURRENCES, budget: budgetOf(MAX_PERIODS) })
    .occurrences.filter(e => !e.signals?.length)

/** Whether a message is about time, or names one of `events` */
function relevant (message, events) {
  if (TIME_WORDS.test(message) || CLOCK.test(message)) return true
  const said = words(message)
  return events.some(e => [...words(e.title)].some(w => said.has(w)))
}

/** The block for chat, or null */
function contextText (events, { zone, now, message }) {
  if (typeof message !== 'string' || !message.trim()) return null
  const next = upcoming(events, { zone, now })
  if (!next.length || !relevant(message, next)) return null
  const lines = next.slice(0, MAX_EVENTS).map(e => {
    const ongoing = startsAt(e, zone) <= now
    return `- ${ongoing ? 'now, ' : ''}${whenLabel(e, zone)}: ${e.title}`
  })
  const more = next.length > MAX_EVENTS ? `\n(${next.length - MAX_EVENTS} more in the next ${WINDOW_DAYS} days)` : ''
  return `The owner's calendar for the next ${WINDOW_DAYS} days (times in ${zone}; now ${time.momentLabel(now, zone)}):\n${lines.join('\n')}${more}`
}

function registerCalendarContext ({ chatContext, store, subscriptions = null, now = () => Date.now() }) {
  const events = async () => [...await store.list(), ...(subscriptions ? await subscriptions.events() : [])]
  return chatContext?.register({
    id: 'upcoming',
    description: 'Your events in the next 7 days (titles and times, not notes), when a message is about time or names one',
    maxTokens: MAX_TOKENS,
    provide: async ({ message }) => contextText(await events(), { zone: await store.zone(), now: now(), message })
  })
}

module.exports = { registerCalendarContext }
