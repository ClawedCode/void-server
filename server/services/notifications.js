// Notification center: short messages for the owner (a failed backup, a peer asking for trust, a plugin
// update), kept in data/notifications/notifications.json and shown under the bell in the header.
//
// - notify({ title, body, priority, source, dedupKey, link }) adds an item. A repeat with the same
//   dedupKey while the earlier item is still unread bumps its count and updatedAt (and takes the newer
//   text) instead of adding another.
// - Every text field passes through the secret scrubber; link must be an in-app path ("/...").
// - The store keeps at most maxItems: read (and dismissed) items go first, oldest first, then unread.
// - Each change emits "notifications:changed" with the unread counts to the owner room only.
// Writes are serialised through one lock, so concurrent calls never lose an item.
const crypto = require('crypto')
const path = require('path')
const { dataPath } = require('../utils/data-dir')
const { readJson, writeJsonAtomic, withLock } = require('../lib/atomic-json')
const { HttpError } = require('../lib/http-error')
const { scrub } = require('../lib/scrub')
const { broadcastToOwner } = require('../utils/broadcast')

const STORE_VERSION = 1
const EVENT = 'notifications:changed'
const PRIORITIES = ['low', 'normal', 'high', 'critical']
const DEFAULT_MAX_ITEMS = 500
const MAX_TITLE = 200
const MAX_BODY = 2000
const MAX_LINK = 500
const MAX_DEDUP_KEY = 200
const MAX_LIST_LIMIT = 200
const ID_PATTERN = /^ntf_[0-9a-f]{12}$/
const SOURCE_PATTERN = /^(core|plugin):[A-Za-z0-9_.:-]{1,100}$/
// In-app path: one leading "/" not followed by another "/" or "\" (both make a protocol-relative URL),
// and no whitespace, backslashes or control characters anywhere.
const LINK_PATTERN = /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/ // eslint-disable-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/g // eslint-disable-line no-control-regex

const iso = (ms) => new Date(ms).toISOString()
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const newId = () => `ntf_${crypto.randomBytes(6).toString('hex')}`
const rank = (priority) => PRIORITIES.indexOf(priority)
const time = (item) => Date.parse(item.updatedAt || item.createdAt || 0)
const bad = (message) => new HttpError(400, message)

const isInAppLink = (link) => typeof link === 'string' && link.length <= MAX_LINK && LINK_PATTERN.test(link)

// Plain text: control characters removed (a body keeps newlines and tabs), scrubbed, clipped.
const plainText = (value, max, { singleLine = false } = {}) => {
  const text = String(value).replace(CONTROL_CHARS, '')
  const flat = singleLine ? text.replace(/\s+/g, ' ') : text
  return clip(scrub(flat.trim()), max)
}

const optionalString = (value, field) => {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw bad(`${field} must be a string`)
  return value
}

// Validated, scrubbed fields for a new item; throws HttpError(400) on bad input.
const normalizeInput = (input = {}) => {
  const { title, body, priority = 'normal', source, dedupKey, link } = input
  if (typeof title !== 'string' || !title.trim()) throw bad('title is required')
  if (!PRIORITIES.includes(priority)) throw bad(`priority must be one of ${PRIORITIES.join(', ')}`)
  if (typeof source !== 'string' || !SOURCE_PATTERN.test(source)) throw bad('source must be core:<name> or plugin:<name>')
  const rawLink = optionalString(link, 'link')
  if (rawLink !== null && !isInAppLink(rawLink)) throw bad('link must be an in-app path starting with /')
  const rawKey = optionalString(dedupKey, 'dedupKey')
  const rawBody = optionalString(body, 'body')
  return {
    title: plainText(title, MAX_TITLE, { singleLine: true }),
    body: rawBody === null ? '' : plainText(rawBody, MAX_BODY),
    priority,
    source: scrub(source),
    dedupKey: rawKey === null ? null : clip(scrub(rawKey), MAX_DEDUP_KEY),
    link: rawLink === null ? null : scrub(rawLink)
  }
}

const isItem = (value) => value !== null && typeof value === 'object' && ID_PATTERN.test(value.id) &&
  typeof value.title === 'string' && PRIORITIES.includes(value.priority)

const assertId = (id) => {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw bad('Invalid notification id')
  return id
}

const countsOf = (items) => {
  const counts = { unread: 0, low: 0, normal: 0, high: 0, critical: 0 }
  for (const item of items) {
    if (item.read || item.dismissed) continue
    counts.unread += 1
    counts[item.priority] += 1
  }
  return counts
}

function createNotificationStore (options = {}) {
  const file = path.resolve(options.file || dataPath('notifications', 'notifications.json'))
  const now = options.now || Date.now
  const emit = options.emit || broadcastToOwner
  const log = options.log || ((line) => console.log(line))
  const maxItems = options.maxItems || DEFAULT_MAX_ITEMS

  let loading = null

  // Items in memory, read once. An unreadable file is logged and replaced on the next write.
  const load = () => {
    loading = loading || readJson(file, { version: STORE_VERSION, items: [] }).then(
      (saved) => (Array.isArray(saved?.items) ? saved.items.filter(isItem) : []),
      (err) => {
        log(`⚠️ Notifications file unreadable, starting fresh: ${err.message}`)
        return []
      })
    return loading
  }

  // Read (and dismissed) items go first, then unread; oldest activity first within each group.
  const evict = (items) => {
    if (items.length <= maxItems) return
    const order = [...items].sort((a, b) => (b.read === true) - (a.read === true) || time(a) - time(b))
    const drop = new Set(order.slice(0, items.length - maxItems))
    items.splice(0, items.length, ...items.filter(i => !drop.has(i)))
  }

  // Serialised read-modify-write: fn(items) returns { result, changed, reason, item }. A change is
  // written before the lock is released, then announced with the new counts.
  const mutate = async (fn) => {
    const outcome = await withLock(`notifications:${file}`, async () => {
      const items = await load()
      const out = fn(items)
      if (!out.changed) return out
      evict(items)
      await writeJsonAtomic(file, { version: STORE_VERSION, items }, { mode: 0o600 })
      return { ...out, counts: countsOf(items) }
    })
    if (outcome.changed) {
      emit(EVENT, { counts: outcome.counts, reason: outcome.reason, ...(outcome.item ? { item: outcome.item } : {}) })
    }
    return outcome.result
  }

  const notify = async (input) => {
    const fields = normalizeInput(input)
    return mutate((items) => {
      const t = iso(now())
      const existing = fields.dedupKey &&
        items.find(i => i.dedupKey === fields.dedupKey && !i.read && !i.dismissed)
      if (existing) {
        Object.assign(existing, {
          title: fields.title,
          body: fields.body,
          link: fields.link,
          priority: rank(fields.priority) > rank(existing.priority) ? fields.priority : existing.priority,
          count: (existing.count || 1) + 1,
          updatedAt: t
        })
        return { result: { ...existing }, changed: true, reason: 'updated', item: { ...existing } }
      }
      const item = { id: newId(), createdAt: t, updatedAt: t, ...fields, read: false, dismissed: false, count: 1 }
      items.push(item)
      return { result: { ...item }, changed: true, reason: 'added', item: { ...item } }
    })
  }

  const update = async (id, reason, apply) => {
    assertId(id)
    return mutate((items) => {
      const found = items.find(i => i.id === id)
      if (!found) throw new HttpError(404, 'Notification not found')
      const changed = apply(found)
      return { result: { ...found }, changed, reason }
    })
  }

  const markRead = (id) => update(id, 'read', (item) => {
    if (item.read) return false
    item.read = true
    return true
  })

  // Dismissed items leave the list (and count as read) until clearRead removes them.
  const dismiss = (id) => update(id, 'dismissed', (item) => {
    if (item.dismissed) return false
    item.dismissed = true
    item.read = true
    return true
  })

  const markAllRead = () => mutate((items) => {
    const unread = items.filter(i => !i.read)
    unread.forEach(i => { i.read = true })
    return { result: unread.length, changed: unread.length > 0, reason: 'read' }
  })

  const clearRead = () => mutate((items) => {
    const before = items.length
    items.splice(0, items.length, ...items.filter(i => !i.read))
    const removed = before - items.length
    return { result: removed, changed: removed > 0, reason: 'cleared' }
  })

  // Visible (not dismissed) items, newest activity first. unread: true/false filters by read state.
  const list = ({ unread, priority, limit = 50, offset = 0 } = {}) => mutate((items) => {
    const matches = items
      .filter(i => !i.dismissed)
      .filter(i => unread === undefined || i.read === !unread)
      .filter(i => priority === undefined || i.priority === priority)
      .sort((a, b) => time(b) - time(a))
    const size = Math.min(Math.max(1, limit), MAX_LIST_LIMIT)
    return {
      result: { items: matches.slice(offset, offset + size).map(i => ({ ...i })), total: matches.length, counts: countsOf(items) },
      changed: false
    }
  })

  const counts = () => mutate((items) => ({ result: countsOf(items), changed: false }))

  return { notify, list, markRead, markAllRead, dismiss, clearRead, counts }
}

// Shared store for the server process (data/notifications/notifications.json), created on first use.
let instance = null
const getNotifications = () => {
  if (!instance) instance = createNotificationStore()
  return instance
}

module.exports = {
  createNotificationStore,
  getNotifications,
  isInAppLink,
  ID_PATTERN,
  PRIORITIES,
  MAX_LIST_LIMIT
}
