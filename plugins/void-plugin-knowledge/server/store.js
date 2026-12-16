// The source ledger, data/void-plugin-knowledge/sources.json: every source the owner added and every revision of it
// that was stored, append-only. A revision lists its passages by memory id and text hash (the text itself lives in
// the memory graph), what changed from the revision before, and the provenance: URL, title, retrieval time, the
// Wikipedia revision id and license, or the page's ETag and Last-Modified. Refreshing never removes a revision: a
// source can be archived (no longer offered to chat, memories kept) or, on the owner's request, deleted with its
// memories (ingest.remove).
//
// The ledger is read once and kept in memory; every change goes through updateJson (one write at a time).
const crypto = require('crypto')

const MAX_SOURCES = 500
const FILE_VERSION = 1

const empty = () => ({ version: FILE_VERSION, sources: [] })

function createSourceStore ({ file, lib }) {
  let cache = null
  let offeredCache = null

  const load = async () => {
    if (!cache) {
      const data = await lib.readJson(file, empty())
      cache = Array.isArray(data?.sources) ? data : empty()
    }
    return cache
  }

  const update = async (fn) => {
    cache = await lib.updateJson(file, empty(), async (current) => {
      const data = Array.isArray(current?.sources) ? current : empty()
      await fn(data)
      return data
    }, { mode: 0o600 })
    offeredCache = null
    return cache
  }

  const list = async () => (await load()).sources
  const get = async (id) => (await load()).sources.find(s => s.id === id) || null

  // The same article or page: Wikipedia by language and key (case of the first letter ignored, as MediaWiki does),
  // a page by its URL
  const sameAs = (a, b) => a.kind === b.kind && (a.kind === 'wikipedia'
    ? a.lang === b.lang && a.key.charAt(0).toUpperCase() + a.key.slice(1) === b.key.charAt(0).toUpperCase() + b.key.slice(1)
    : a.url === b.url)
  const find = async (described) => (await load()).sources.find(s => sameAs(s, described)) || null
  const isFull = async () => (await load()).sources.length >= MAX_SOURCES
  const fullError = (HttpError) => new HttpError(400, `At most ${MAX_SOURCES} sources: delete one first`)

  /** A new source with its first revision; 409 when it is already in the ledger, 400 when the ledger is full. */
  const add = async (source, revision, { HttpError }) => {
    let added = null
    await update((data) => {
      const existing = data.sources.find(s => sameAs(s, source))
      if (existing) throw Object.assign(new HttpError(409, `"${existing.title}" is already a source: refresh it instead`), { sourceId: existing.id })
      if (data.sources.length >= MAX_SOURCES) throw fullError(HttpError)
      added = {
        id: `src_${crypto.randomBytes(6).toString('hex')}`,
        ...source,
        addedAt: revision.retrievedAt,
        lastCheckedAt: revision.retrievedAt,
        archived: false,
        revisions: [{ n: 1, ...revision }]
      }
      data.sources.push(added)
    })
    return added
  }

  /** Records a check of a source: a new revision (when `revision` is given) and the time it was checked. */
  const recordCheck = async (id, { revision = null, checkedAt, patch = {} }) => {
    let updated = null
    await update((data) => {
      const source = data.sources.find(s => s.id === id)
      if (!source) return
      Object.assign(source, patch, { lastCheckedAt: checkedAt })
      if (revision) source.revisions.push({ n: source.revisions.length + 1, ...revision })
      updated = source
    })
    return updated
  }

  const setArchived = async (id, archived) => {
    let updated = null
    await update((data) => {
      const source = data.sources.find(s => s.id === id)
      if (!source) return
      source.archived = archived
      updated = source
    })
    return updated
  }

  /**
   * A source's scheduled refresh (scheduled.js): `fn(current, source)` returns the new setting, or null for off.
   * Resolves the updated source, or null when it is gone.
   */
  const updateRefresh = async (id, fn) => {
    let updated = null
    await update((data) => {
      const source = data.sources.find(s => s.id === id)
      if (!source) return
      const next = fn(source.refresh || null, source)
      if (next) source.refresh = next
      else delete source.refresh
      updated = source
    })
    return updated
  }

  /** Forgets a source and its revisions. Resolves the removed source, or null. */
  const remove = async (id) => {
    let removed = null
    await update((data) => {
      const i = data.sources.findIndex(s => s.id === id)
      if (i >= 0) [removed] = data.sources.splice(i, 1)
    })
    return removed
  }

  /**
   * The passages chat may be offered: the latest revision of every source that is not archived, without passages
   * that showed prompt-injection signals. Map memoryId -> { source, revision }.
   */
  const offered = async () => {
    if (offeredCache) return offeredCache
    const out = new Map()
    for (const source of (await load()).sources) {
      if (source.archived) continue
      const latest = source.revisions.at(-1)
      for (const chunk of latest?.chunks || []) {
        if (!chunk.signals?.length) out.set(chunk.memoryId, { source, revision: latest })
      }
    }
    offeredCache = out
    return out
  }

  return { load, list, get, find, isFull, fullError, add, recordCheck, setArchived, updateRefresh, remove, offered }
}

module.exports = { createSourceStore, MAX_SOURCES }
