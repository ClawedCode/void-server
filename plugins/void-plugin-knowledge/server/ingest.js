// Adding and refreshing a source: fetch, clean and chunk, write the passages as memories in the plugin's scope,
// and record the revision in the ledger. One ingest runs at a time.
//
// Refreshing never overwrites. A revision whose text is unchanged records only the check. A changed one keeps the
// memories of passages that are the same, writes new memories for the rest, links each new passage to the old
// passage it most resembles with SUPERSEDES (the old memory stays, marked superseded, so the graph shows how the
// source changed), and lists old passages with no successor as retired: still in the graph, no longer offered.
const crypto = require('crypto')
const { parseSourceInput, fetchSource } = require('./sources')
const { chunkDocument, diffChunks } = require('./chunk')

const CATEGORY = 'discovery'
const IMPORTANCE = 0.4
const LOCK = 'void-plugin-knowledge:ingest'

const dayOf = (iso) => (typeof iso === 'string' ? iso.slice(0, 10) : null)

/** The provenance line every passage of a revision carries as its memory context */
function provenanceOf (source, fetched, retrievedAt) {
  const parts = source.kind === 'wikipedia'
    ? [
        `Wikipedia (${source.lang}): "${fetched.title}", revision ${fetched.revisionId}${fetched.revisionTimestamp ? ` of ${dayOf(fetched.revisionTimestamp)}` : ''}, retrieved ${dayOf(retrievedAt)}`,
        fetched.permalink,
        fetched.license?.title || null
      ]
    : [
        `Web page: "${fetched.title}", retrieved ${dayOf(retrievedAt)}${fetched.revisionTimestamp ? ` (last modified ${dayOf(fetched.revisionTimestamp)})` : ''}`,
        fetched.permalink
      ]
  return parts.filter(Boolean).join(' · ').slice(0, 1000)
}

const contentHashOf = (chunks) => crypto.createHash('sha256').update(chunks.map(c => c.hash).join('\n')).digest('hex').slice(0, 32)
const tagsOf = (source) => ['knowledge', source.kind === 'wikipedia' ? 'wikipedia' : 'web-page']
const signalsOf = (chunks) => [...new Set(chunks.flatMap(c => c.signals))].sort()

function createIngest ({ store, memoryScope, web, lib, log = () => {}, now = () => new Date().toISOString() }) {
  const { HttpError, withLock } = lib

  const requireGraph = async () => {
    if (!await memoryScope.available()) throw new HttpError(503, 'The memory graph is not connected (Neo4j): sources are stored as memories, so start it first')
  }

  const chunked = (source, fetched) => {
    const result = chunkDocument(fetched.doc, { wikipedia: source.kind === 'wikipedia', lib })
    if (!result.chunks.length) throw new HttpError(422, 'Found no readable text there')
    return result
  }

  const writeMemories = (source, fetched, retrievedAt, chunks) => (chunks.length
    ? memoryScope.add(chunks.map(c => ({
        text: c.text,
        context: provenanceOf(source, fetched, retrievedAt),
        category: CATEGORY,
        tags: tagsOf(source),
        importance: IMPORTANCE
      })), { untrusted: true })
    : Promise.resolve([]))

  const revisionOf = (fetched, retrievedAt, result, chunkEntries, changes, extra = {}) => ({
    retrievedAt,
    revisionId: fetched.revisionId,
    revisionTimestamp: fetched.revisionTimestamp,
    permalink: fetched.permalink,
    license: fetched.license,
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    contentHash: contentHashOf(result.chunks),
    chars: result.chars,
    hiddenRemoved: result.removed,
    truncated: result.truncated,
    signals: signalsOf(result.chunks),
    changes,
    chunks: chunkEntries,
    ...extra
  })

  /** Add a source from the owner's input. Resolves { source }. */
  const add = (input, { lang } = {}) => {
    const described = parseSourceInput(input, { lang }, { HttpError })
    return withLock(LOCK, async () => {
      await requireGraph()
      const known = await store.find(described)
      if (known) throw Object.assign(new HttpError(409, `"${known.title}" is already a source: refresh it instead`), { sourceId: known.id })
      const fetched = await fetchSource(described, { web, HttpError })
      const source = described.kind === 'wikipedia'
        ? { kind: 'wikipedia', lang: described.lang, key: fetched.key, title: fetched.title, url: fetched.url }
        : { kind: 'page', url: described.url, title: fetched.title }
      const result = chunked(source, fetched)
      const retrievedAt = now()
      const created = await writeMemories(source, fetched, retrievedAt, result.chunks)
      const entries = result.chunks.map((c, i) => ({ memoryId: created[i].id, hash: c.hash, signals: c.signals }))
      const changes = { added: entries.length, kept: 0, replaced: 0, retired: 0 }
      const saved = await store.add(source, revisionOf(fetched, retrievedAt, result, entries, changes), { HttpError })
      log(`📚 Added ${source.kind} source ${saved.id}: ${entries.length} passages`)
      return { source: saved }
    })
  }

  /** Fetch a source again. Resolves { source, changed }; a changed source gains a revision. */
  const refresh = (id) => withLock(LOCK, async () => {
    const source = await store.get(id)
    if (!source) throw new HttpError(404, 'No such source')
    await requireGraph()
    const fetched = await fetchSource(source, { web, HttpError })
    const latest = source.revisions.at(-1)
    const checkedAt = now()
    const sameRevision = source.kind === 'wikipedia' && fetched.revisionId === latest.revisionId
    const result = sameRevision ? null : chunked(source, fetched)
    if (!result || contentHashOf(result.chunks) === latest.contentHash) {
      // A new Wikipedia revision whose readable text is the same (a reference or template edit) writes nothing
      const patch = source.kind === 'wikipedia' ? { lastCheckedRevisionId: fetched.revisionId } : {}
      return { source: await store.recordCheck(id, { checkedAt, patch }), changed: false }
    }

    const oldMemories = await memoryScope.get(latest.chunks.map(c => c.memoryId))
    const previous = latest.chunks.map((c, j) => ({ hash: c.hash, text: oldMemories[j]?.text }))
    const diff = diffChunks(previous, result.chunks)
    const fresh = [...diff.replaced.map(([i]) => i), ...diff.added].sort((a, b) => a - b)
    const created = await writeMemories(source, fetched, checkedAt, fresh.map(i => result.chunks[i]))
    const newId = new Map(fresh.map((i, k) => [i, created[k].id]))
    const keptFrom = new Map(diff.kept)
    const replacedFrom = new Map(diff.replaced)

    // Links are history, not a condition for keeping the revision: one that cannot be made (the owner deleted the
    // old memory, or moved it out of the scope) is counted and the rest go on
    const label = source.kind === 'wikipedia'
      ? `Wikipedia revision ${latest.revisionId} → ${fetched.revisionId}`
      : `page copy #${latest.n} (retrieved ${dayOf(latest.retrievedAt)}) → #${latest.n + 1} (retrieved ${dayOf(checkedAt)})`
    let linkErrors = 0
    for (const [i, j] of diff.replaced) {
      await memoryScope.supersede(newId.get(i), latest.chunks[j].memoryId, { note: `${label} (knowledge plugin)` })
        .catch((err) => { linkErrors++; log(`⚠️ Could not link a refreshed passage of ${id}: ${err.code || err.status || err.name}`) })
    }

    const entries = result.chunks.map((c, i) => ({
      memoryId: keptFrom.has(i) ? latest.chunks[keptFrom.get(i)].memoryId : newId.get(i),
      hash: c.hash,
      signals: c.signals,
      ...(replacedFrom.has(i) && { supersedes: latest.chunks[replacedFrom.get(i)].memoryId })
    }))
    const changes = { added: diff.added.length, kept: diff.kept.length, replaced: diff.replaced.length, retired: diff.retired.length }
    const revision = revisionOf(fetched, checkedAt, result, entries, changes, {
      retired: diff.retired.map(j => latest.chunks[j].memoryId),
      ...(linkErrors && { linkErrors })
    })
    const patch = source.kind === 'wikipedia' ? { title: fetched.title, key: fetched.key, url: fetched.url } : { title: fetched.title }
    const saved = await store.recordCheck(id, { revision, checkedAt, patch })
    log(`📚 Refreshed ${id}: revision ${saved.revisions.length}, ${changes.added} added, ${changes.replaced} replaced, ${changes.kept} kept, ${changes.retired} retired`)
    return { source: saved, changed: true }
  })

  return { add, refresh }
}

module.exports = { createIngest, provenanceOf, CATEGORY }
