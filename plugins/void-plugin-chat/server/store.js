// Peer chat on disk, under data/void-plugin-chat/:
//   settings.json                    the owner's settings (policy.normalizeSettings)
//   conversations/<serverId>.json    one conversation per peer: { version, serverId, peerName, messages: [...] }
// Every write is atomic and owner-only (0600); a read-modify-write of one file runs one at a time. Message text is
// kept as the sender wrote it after cleanText; nothing here is sent to a model or written to the memory graph.
const fs = require('fs')
const { LIMITS, normalizeSettings, isServerId } = require('./policy')

const MODE = { mode: 0o600 }

const httpError = (HttpError, status, message, code) => Object.assign(new HttpError(status, message), code ? { code } : {})

function createStore ({ dataDir, lib }) {
  const { resolveInside, readJson, writeJsonAtomic, updateJson, withLock, HttpError } = lib
  const settingsFile = resolveInside(dataDir, 'settings.json')
  const dir = resolveInside(dataDir, 'conversations')
  const fileOf = (serverId) => {
    if (!isServerId(serverId)) throw httpError(HttpError, 400, 'Not a server ID')
    return resolveInside(dir, `${serverId}.json`)
  }
  const lockOf = (serverId) => `void-plugin-chat:${serverId}`

  // ---- settings ----
  const readSettings = async () => normalizeSettings(await readJson(settingsFile, null))
  const updateSettings = async (fn) => normalizeSettings(await updateJson(settingsFile, null, async (raw) => fn(normalizeSettings(raw)), MODE))

  // ---- conversations ----
  const names = async () => (await fs.promises.readdir(dir).catch(err => (err.code === 'ENOENT' ? [] : Promise.reject(err))))
    .filter(n => n.endsWith('.json') && isServerId(n.slice(0, -5)))

  const get = async (serverId) => readJson(fileOf(serverId), null)

  /** Summaries, newest first: no counts of unread anything, only what the list shows */
  const list = async () => {
    const all = await Promise.all((await names()).map(n => readJson(resolveInside(dir, n), null)))
    return all.filter(Boolean).map(c => {
      const last = c.messages.at(-1)
      return { serverId: c.serverId, peerName: c.peerName || null, lastAt: last?.at || c.createdAt, lastDirection: last?.dir || null, messages: c.messages.length }
    }).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)))
  }

  // Runs fn(conversation) on a peer's conversation, creating it when `create` is given and it does not exist;
  // fn returns what to answer, and changes the conversation in place
  const change = (serverId, fn, { create = null } = {}) => withLock(lockOf(serverId), async () => {
    const file = fileOf(serverId)
    let conversation = await readJson(file, null)
    if (!conversation) {
      if (!create) throw httpError(HttpError, 404, 'No conversation with this peer')
      if ((await names()).length >= LIMITS.maxConversations) {
        throw httpError(HttpError, 409, `At most ${LIMITS.maxConversations} conversations are kept: delete some first`, 'full')
      }
      conversation = { version: 1, serverId, peerName: null, createdAt: new Date().toISOString(), messages: [] }
    }
    if (create?.peerName) conversation.peerName = create.peerName
    const result = await fn(conversation)
    await writeJsonAtomic(file, conversation, MODE)
    return result
  })

  /**
   * Add a message. `dir: 'in'` messages are deduplicated by id (a retry by the sender adds nothing: { added:
   * false }). A full conversation refuses (409 full).
   */
  const append = (serverId, peerName, message) => change(serverId, (conversation) => {
    if (conversation.messages.some(m => m.id === message.id && m.dir === message.dir)) return { added: false, message: null }
    if (conversation.messages.length >= LIMITS.maxMessages) {
      throw httpError(HttpError, 409, `This conversation holds ${LIMITS.maxMessages} messages, the most kept: save what matters and delete it to go on`, 'full')
    }
    conversation.messages.push(message)
    return { added: true, message }
  }, { create: { peerName } })

  const hasMessage = async (serverId, dir, id) => Boolean((await get(serverId))?.messages.some(m => m.id === id && m.dir === dir))

  /** Change one message with patch(message) (in place); 404 when it is not there */
  const updateMessage = (serverId, id, patch) => change(serverId, (conversation) => {
    const message = conversation.messages.find(m => m.id === id)
    if (!message) throw httpError(HttpError, 404, 'No such message')
    patch(message)
    return { ...message }
  })

  const remove = (serverId) => withLock(lockOf(serverId), async () => {
    const file = fileOf(serverId)
    if (!fs.existsSync(file)) throw httpError(HttpError, 404, 'No conversation with this peer')
    await fs.promises.rm(file, { force: true })
  })

  return { readSettings, updateSettings, list, get, append, hasMessage, updateMessage, remove }
}

module.exports = { createStore }
