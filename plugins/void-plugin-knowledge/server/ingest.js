// Adding and refreshing a source: fetch, clean and chunk, write the passages as memories in the plugin's scope,
// and record the revision in the ledger. One ingest runs at a time.
//
// Refreshing never overwrites. A revision whose text is unchanged records only the check. A changed one keeps the
// memories of passages that are the same, writes new memories for the rest, links each new passage to the old
// passage it most resembles with SUPERSEDES (the old memory stays, marked superseded, so the graph shows how the
// source changed), and lists old passages with no successor as retired: still in the graph, no longer offered.
// Memories are removed only when the owner deletes a source, or to undo a write the ledger could not record.
const crypto = require('crypto')
const { parseSourceInput, fetchSource, fetchWikipediaLatest } = require('./sources')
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

  // In batches the memoryScope capability accepts
  const BATCH = 200
  const inBatches = async (ids, fn) => {
    const out = []
    for (let i = 0; i < ids.length; i += BATCH) out.push(...[].concat(await fn(ids.slice(i, i + BATCH))))
    return out
  }
  // The plugin's own memories among `ids` (null for one that was deleted or moved out of the scope)
  const memoriesOf = (ids) => inBatches(ids, batch => memoryScope.get(batch))
  // Undo a write whose ledger entry could not be recorded, so no memory is left that no source lists
  const discard = (ids) => inBatches(ids, batch => memoryScope.remove(batch))
    .catch(err => log(`⚠️ Could not remove ${ids.length} unrecorded passages: ${err.code || err.status || err.name}`))

  const assertNew = async (described) => {
    const known = await store.find(described)
    if (known) throw Object.assign(new HttpError(409, `"${known.title}" is already a source: refresh it instead`), { sourceId: known.id })
  }

  /** Add a source from the owner's input. Resolves { source }. */
  const add = (input, { lang } = {}) => {
    const described = parseSourceInput(input, { lang }, { HttpError })
    return withLock(LOCK, async () => {
      await requireGraph()
      await assertNew(described)
      if (await store.isFull()) throw store.fullError(HttpError)
      const fetched = await fetchSource(described, { web, HttpError })
      const result = chunked(described, fetched)
      const { title } = result
      const source = described.kind === 'wikipedia'
        ? { kind: 'wikipedia', lang: described.lang, key: fetched.key, title, url: fetched.url }
        : { kind: 'page', url: described.url, title }
      // Every check before anything is written: the article a title redirects to ("Graph DB" -> "Graph database"),
      // or the page a URL redirects to, may already be a source
      await assertNew(source)
      if (source.kind === 'page' && fetched.url !== described.url) await assertNew({ kind: 'page', url: fetched.url })
      const retrievedAt = now()
      const created = await writeMemories(source, { ...fetched, title }, retrievedAt, result.chunks)
      const entries = result.chunks.map((c, i) => ({ memoryId: created[i].id, hash: c.hash, signals: c.signals }))
      const changes = { added: entries.length, kept: 0, replaced: 0, retired: 0 }
      const saved = await store.add(source, revisionOf(fetched, retrievedAt, result, entries, changes), { HttpError })
        .catch(async (err) => {
          await discard(created.map(c => c.id))
          throw err
        })
      log(`📚 Added ${source.kind} source ${saved.id}: ${entries.length} passages`)
      return { source: saved }
    })
  }

  /**
   * Fetch a source again. Resolves { source, changed }; a changed source gains a revision. `shouldRun(source)` is
   * asked once the lock is held (a scheduled run: the source may have been switched off, archived or refreshed while
   * it waited); when it says no, nothing is fetched and this resolves { skipped: true }.
   */
  const refresh = (id, { shouldRun } = {}) => withLock(LOCK, async () => {
    const source = await store.get(id)
    if (!source) throw new HttpError(404, 'No such source')
    if (shouldRun && !shouldRun(source)) return { skipped: true }
    await requireGraph()
    const latest = source.revisions.at(-1)
    // A passage whose memory the owner deleted is written again, even when the source itself did not change
    const oldMemories = await memoriesOf(latest.chunks.map(c => c.memoryId))
    const missing = oldMemories.filter(m => !m).length
    // A Wikipedia article is asked for its current revision id first: when that is one already seen and no passage
    // is missing, the check is recorded without downloading the article
    const known = (revisionId) => revisionId === latest.revisionId || revisionId === source.lastCheckedRevisionId
    if (source.kind === 'wikipedia' && !missing) {
      const revisionId = await fetchWikipediaLatest(source, { web, HttpError })
      if (known(revisionId)) return { source: await store.recordCheck(id, { checkedAt: now(), patch: { lastCheckedRevisionId: revisionId } }), changed: false }
    }
    const fetched = await fetchSource(source, { web, HttpError })
    const checkedAt = now()
    const sameRevision = source.kind === 'wikipedia' && known(fetched.revisionId)
    const result = sameRevision && !missing ? null : chunked(source, fetched)
    if (!missing && (!result || contentHashOf(result.chunks) === latest.contentHash)) {
      // A new Wikipedia revision whose readable text is the same (a reference or template edit) writes nothing
      const patch = source.kind === 'wikipedia' ? { lastCheckedRevisionId: fetched.revisionId } : {}
      return { source: await store.recordCheck(id, { checkedAt, patch }), changed: false }
    }

    const previous = latest.chunks.map((c, j) => (oldMemories[j] ? { hash: c.hash, text: oldMemories[j].text } : { hash: null }))
    const diff = diffChunks(previous, result.chunks)
    const fresh = [...diff.replaced.map(([i]) => i), ...diff.added].sort((a, b) => a - b)
    const created = await writeMemories(source, { ...fetched, title: result.title }, checkedAt, fresh.map(i => result.chunks[i]))
    const newId = new Map(fresh.map((i, k) => [i, created[k].id]))
    const keptFrom = new Map(diff.kept)
    const replacedFrom = new Map(diff.replaced)
    const retired = diff.retired.filter(j => oldMemories[j])

    // Links are history, not a condition for keeping the revision: one that cannot be made (the owner moved the old
    // memory out of the scope meanwhile) is counted and the rest go on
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
    const changes = { added: diff.added.length, kept: diff.kept.length, replaced: diff.replaced.length, retired: retired.length }
    const revision = revisionOf(fetched, checkedAt, result, entries, changes, {
      retired: retired.map(j => latest.chunks[j].memoryId),
      ...(missing && { missing }),
      ...(linkErrors && { linkErrors })
    })
    const patch = source.kind === 'wikipedia' ? { title: result.title, key: fetched.key, url: fetched.url, lastCheckedRevisionId: fetched.revisionId } : { title: result.title }
    const saved = await store.recordCheck(id, { revision, checkedAt, patch })
      .catch(async (err) => {
        await discard(created.map(c => c.id))
        throw err
      })
    log(`📚 Refreshed ${id}: revision ${saved.revisions.length}, ${changes.added} added, ${changes.replaced} replaced, ${changes.kept} kept, ${changes.retired} retired${missing ? `, ${missing} deleted passages written again` : ''}`)
    return { source: saved, changed: true }
  })

  /**
   * Delete a source on the owner's request: the memories of every revision (those still in the plugin's scope; one
   * the owner moved to another scope stays), then its ledger entry. Resolves { source, removed }.
   */
  const remove = (id) => withLock(LOCK, async () => {
    const source = await store.get(id)
    if (!source) throw new HttpError(404, 'No such source')
    await requireGraph()
    const ids = [...new Set(source.revisions.flatMap(r => r.chunks.map(c => c.memoryId)))]
    const own = (await memoriesOf(ids)).filter(Boolean).map(m => m.id)
    const removed = own.length ? (await inBatches(own, batch => memoryScope.remove(batch))).reduce((n, r) => n + r.removed, 0) : 0
    await store.remove(id)
    log(`📚 Deleted source ${id} and ${removed} of its passages`)
    return { source, removed }
  })

  return { add, refresh, remove }
}

module.exports = { createIngest, provenanceOf, CATEGORY }
