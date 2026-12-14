// What the live-code plugin shares with the rest of the server, all optional (it works without them):
//
// - chatContext capability: while a session is live, chat learns what is on stream (the session title, whether
//   suggestions are open, how many wait, and the latest approved suggestions). Nothing is added without a live
//   session. Suggestions are audience text, so chat labels the block as plugin-provided untrusted data.
// - bus capability: emits `session-opened` (session id, title, time) for other plugins (the Discord plugin can
//   announce it), and requests `cards.render` to turn an approved suggestion into a quote card.
const MAX_APPROVED_IN_CONTEXT = 5
const CONTEXT_MAX_TOKENS = 250

const hhmm = (iso) => (typeof iso === 'string' ? iso.slice(11, 16) : '?')

/** The chat context text for the live session, or null when no session is live */
async function liveSessionContext ({ store, approved }) {
  const { session, pending } = await store.read()
  if (!session) return null
  const items = (await approved.list())
    .filter(item => item.payload?.sessionId === session.id)
    .sort((a, b) => String(b.payload.approvedAt).localeCompare(String(a.payload.approvedAt)))
    .slice(0, MAX_APPROVED_IN_CONTEXT)
  const lines = [
    `Live-code session "${session.title}" is live since ${hhmm(session.openedAt)} UTC. Audience suggestions are ${session.submissions ? 'open' : 'closed'}; ${pending.length} wait for the operator's approval.`
  ]
  if (items.length) {
    lines.push('Approved audience suggestions, newest first:')
    for (const { payload } of items) {
      lines.push(`- "${payload.text}"${payload.name ? ` (from ${payload.name})` : ''}, approved ${hhmm(payload.approvedAt)} UTC`)
    }
  }
  return lines.join('\n')
}

function createConnections ({ store, approved, chatContext, bus, log }) {
  chatContext?.register({
    id: 'live-session',
    description: 'While a live-code session is live: its title, whether suggestions are open, and the latest approved audience suggestions',
    maxTokens: CONTEXT_MAX_TOKENS,
    provide: () => liveSessionContext({ store, approved })
  })

  return {
    // Tells subscribed plugins; never holds up or fails opening the session
    sessionOpened: (session) => {
      if (!bus) return
      Promise.resolve()
        .then(() => bus.emit('session-opened', { sessionId: session.id, title: session.title, openedAt: session.openedAt }))
        .catch(err => log.warn(`⚠️ session-opened not sent: ${err.code || err.message}`))
    },

    // A quote card of an approved suggestion through the cards plugin: resolves to the card record
    cardFor: (payload) => {
      if (!bus) throw Object.assign(new Error('The bus capability is not available'), { status: 503 })
      return bus.request('cards.render', {
        template: 'quote',
        theme: 'dark',
        size: 'landscape',
        fields: { quote: payload.text, author: payload.name || '', source: 'Live code' }
      }, { timeoutMs: 30_000 })
    }
  }
}

module.exports = { createConnections }
