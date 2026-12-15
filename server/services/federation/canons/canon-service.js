// Canons (ADR 0028): signed curation lists of published records that anyone can publish and any server can subscribe
// to. This service signs canon documents with this server's wallet (create, draft a version, approve, propose),
// fetches and stores other people's (by CID, and from peers that hold them), keeps the owner's subscriptions, and
// brings a subscribed canon's records in through the record importer: held in the memory inbox under the canon's
// scope (or approved at once when the owner chose that for the subscription), never trusted beyond that.
//
// Subscriptions live in data/federation/canon-subscriptions.json (beside the append-only canon store, which a
// snapshot restore never rewrites; this file is ordinary state):
// { subscriptions: { [canon]: { canon, active, mode, subscribedAt, unsubscribedAt, checkpoint, lastHead,
//   history: [{ at, action, mode?, version? }], chosen: [{ at, branch }], lastSync, error, entries: { [record]: { outcome, at,
//   memoryId?, inboxId? } } } } }. `chosen`: the forks the owner chose a branch at (the version before the fork, the
//   branch), kept with each branch's first version so the owner can switch back.
// Unsubscribing keeps the entry (active false): nothing is deleted, the canon's memories only leave recall.
//
// The pin: `checkpoint` is the version the owner chose to follow (on subscribing, or by following a branch) and
// `lastHead` the last version this server accepted since. The followed line runs from the checkpoint through
// lastHead and on, one counted version at a time; a fork on it holds the head until the owner follows a branch
// (canon-state.js), whose versions are then fetched forward. A canon created here is pinned at its genesis, with an
// inactive entry. Only what the owner needs to see is kept (admitVersion, prune).
const path = require('path')
const { HttpError } = require('../../../lib/http-error')
const { readJson, updateJson, writeJsonAtomic } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { isRecordCid, isPlainObject } = require('../records/record-format')
const { buildCanonDoc, verifyCanonDoc, canonOf, canonScope, MAX_RECORDS, MAX_LIST, MAX_DOC_BYTES } = require('./canon-format')
const { resolveCanon, countCanon } = require('./canon-state')
const { weighProposals, listProposalWeighers } = require('./canon-weights')

const MODES = ['review', 'auto']
const MAX_ACTIVE = 8
const MAX_HISTORY = 50
// Records brought in per canon per sync; the rest wait for the next one
const IMPORTS_PER_SYNC = 25
// Documents taken from one peer's answer for one canon per sync, and versions walked back to the genesis
const MAX_DOCS_PER_PEER = 10000
const DOCS_PAGE = 1000
// Documents kept per canon: what the owner needs to see (the followed line, the first version of each branch off it,
// the versions waiting after its end) and their approvals, bounded by the stewards of each version on the line rather
// than by counts (ADR 0028). Proposals no version accepts are bounded per author and overall, the oldest of keys with
// no standing dropped first.
const MAX_OPEN_PROPOSALS = 200
const MAX_REFUSED = 10000
// Approvals held during one sync for versions that do not count without them
const MAX_SUPPORT = 1000
const MAX_PROPOSALS_PER_AUTHOR = 20
// A document dated further ahead than this is refused (createdAt is only ever shown, but a date from the future is
// a lie the owner should not be shown)
const MAX_SKEW_MS = 600000
const MAX_WALK = 1000
// Bytes one walk back along prev may fetch, and one peer's documents one sync may fetch
const MAX_WALK_BYTES = 4194304
const MAX_PEER_BYTES = 67108864
const PEER_TIMEOUT_MS = 15000
const IPFS_TIMEOUT_MS = 15000
const DOCS_PATH = (canon) => `/api/federation/canons/${canon}/docs`
const DOC_PATH = (cid) => `/api/federation/canons/doc/${cid}`
const JOB_ID = 'federation-canon-sync'
const JOB_EVERY_MS = 21600000
const PEER_TRUST = ['verified', 'trusted']
// What an import outcome means for the next sync: these are settled and are not tried again
const SETTLED = new Set(['in-canon', 'local', 'own', 'withdrawn', 'not-root', 'decided', 'accepted', 'blocked', 'invalid'])

// A refusal that holds whatever this server holds or follows: the document can never be kept for that canon
const permanent = (message) => Object.assign(new HttpError(400, message), { permanent: true })
// A refusal that holds until the end of the followed line moves: the document does not fit what is kept now
const structural = (status, message) => Object.assign(new HttpError(status, message), { structural: true })
const assertCid = (cid, what = 'canon') => {
  if (!isRecordCid(cid)) throw new HttpError(400, `Not a ${what} CID`)
}

const normalizeSubscriptions = (raw) => {
  const subs = Object.create(null)
  const list = isPlainObject(raw?.subscriptions) ? raw.subscriptions : {}
  for (const [canon, sub] of Object.entries(list)) {
    if (!isRecordCid(canon) || !isPlainObject(sub)) continue
    subs[canon] = {
      canon,
      active: sub.active === true,
      mode: MODES.includes(sub.mode) ? sub.mode : 'review',
      subscribedAt: typeof sub.subscribedAt === 'string' ? sub.subscribedAt : null,
      unsubscribedAt: typeof sub.unsubscribedAt === 'string' ? sub.unsubscribedAt : null,
      history: Array.isArray(sub.history) ? sub.history.filter(isPlainObject).slice(-MAX_HISTORY) : [],
      chosen: Array.isArray(sub.chosen) ? sub.chosen.filter((c) => isPlainObject(c) && isRecordCid(c.at) && isRecordCid(c.branch)).slice(-MAX_HISTORY) : [],
      lastSync: typeof sub.lastSync === 'string' ? sub.lastSync : null,
      checkpoint: isRecordCid(sub.checkpoint) ? sub.checkpoint : null,
      lastHead: isRecordCid(sub.lastHead) ? sub.lastHead : null,
      error: typeof sub.error === 'string' ? sub.error : null,
      entries: Object.assign(Object.create(null), isPlainObject(sub.entries) ? Object.fromEntries(Object.entries(sub.entries).filter(([cid, e]) => isRecordCid(cid) && isPlainObject(e))) : {})
    }
  }
  return { subscriptions: subs }
}

// The problem with a list of record CIDs given in a request, or null
const recordListProblem = (field, list, max) => {
  if (!Array.isArray(list) || list.length > max) return `${field} must be a list of at most ${max} record CIDs`
  if (!list.every(isRecordCid)) return `${field} must hold only record CIDs (bafkrei...)`
  return new Set(list).size === list.length ? null : `${field} must not repeat a CID`
}

// The stewards who decide the canon's next change: the followed version's, else the one proposed, else the genesis's
const currentStewards = (state) => (state.head ?? state.proposedHead ?? state.versions[0])?.stewards ?? []
// The version a subscription follows from: the last one accepted, else the checkpoint
const pinOf = (sub) => sub?.lastHead ?? sub?.checkpoint ?? null
const newSub = (canon) => ({ canon, active: false, mode: 'review', subscribedAt: null, unsubscribedAt: null, checkpoint: null, lastHead: null, entries: Object.create(null), history: [], chosen: [], lastSync: null, error: null })

// A version's records after the accepted proposals: removals taken out, additions appended in order
const applyProposals = (records, proposals) => {
  const removed = new Set(proposals.flatMap((p) => p.remove))
  const out = records.filter((c) => !removed.has(c))
  for (const cid of proposals.flatMap((p) => p.add)) if (!out.includes(cid)) out.push(cid)
  return out
}

function createCanonService({ store, wallet, ipfs, peers, fetchPeer, importer, graph, features, file = dataPath('federation', 'canon-subscriptions.json'), now = () => new Date(), limits = {} }) {
  const { openProposals = MAX_OPEN_PROPOSALS, proposalsPerAuthor = MAX_PROPOSALS_PER_AUTHOR } = limits
  // Documents a peer listed that were refused, not fetched again: `canon cid` for those that can never be kept for
  // that canon (not a valid document, another canon's, signed by a key that is not a steward, or following one of
  // those), `canon@tip cid` for those that do not fit what is kept while the followed line ends at `tip` (after a
  // version off the line, a third from one key, too deep to walk). Bounded, oldest forgotten first, and kept across
  // restarts in canon-refused.json beside the subscriptions. An owner's import or follow never consults it.
  const refusedFile = path.join(path.dirname(file), 'canon-refused.json')
  const refused = new Set()
  let refusedLoad = null
  let refusedDirty = false
  const loadRefused = () => (refusedLoad ||= readJson(refusedFile, {}).then((raw) => {
    for (const key of (Array.isArray(raw?.keys) ? raw.keys : []).filter((k) => typeof k === 'string').slice(-MAX_REFUSED)) refused.add(key)
  }))
  const refusedKeys = (canon, cid, tip) => [`${canon} ${cid}`, `${canon}@${tip ?? 'none'} ${cid}`]
  const isRefused = (canon, cid, tip) => refusedKeys(canon, cid, tip).some((k) => refused.has(k))
  const noteRefused = (canon, cids, err, tip) => {
    if (!err?.permanent && !err?.structural) return
    for (const cid of cids) {
      const key = refusedKeys(canon, cid, tip)[err.permanent ? 0 : 1]
      refused.delete(key)
      refused.add(key)
      if (refused.size > MAX_REFUSED) refused.delete(refused.values().next().value)
    }
    refusedDirty = true
  }
  const saveRefused = async () => {
    if (!refusedDirty) return
    refusedDirty = false
    await writeJsonAtomic(refusedFile, { keys: [...refused] }, { mode: 0o600 })
  }
  const readSubs = async () => normalizeSubscriptions(await readJson(file, {}))
  const updateSubs = (fn) => updateJson(file, {}, async (raw) => {
    const state = normalizeSubscriptions(raw)
    await fn(state.subscriptions)
    return state
  })

  // ---- signing ----

  const availability = () => {
    const missing = []
    const walletOn = features.isEnabled('wallet')
    const author = walletOn ? wallet.author() : null
    if (!walletOn) missing.push('The wallet feature is off, so canon documents cannot be signed.')
    else if (!author) missing.push('No wallet is set up, so canon documents cannot be signed.')
    if (!features.isEnabled('federation')) missing.push('The federation feature is off.')
    return missing.length ? { available: false, reason: missing.join(' '), author: author || null } : { available: true, reason: null, author }
  }
  const requireSigner = () => {
    const { available, reason, author } = availability()
    if (!available) throw new HttpError(409, reason)
    return author
  }
  // The key this server signs with for a steward list: the default wallet when it is a steward, else any wallet
  // address here that is one, else null
  const stewardKey = (stewards) => {
    if (!features.isEnabled('wallet')) return null
    const preferred = wallet.author()
    if (preferred && stewards.includes(preferred)) return preferred
    return stewards.find((key) => wallet.holds(key)) ?? null
  }

  // Stores an own document and offers it to IPFS (when on) so others can fetch it by CID
  const keepOwn = async ({ cid, bytes, doc }) => {
    await storeDoc(canonOf(doc, cid), cid, bytes, doc, 'own')
    console.log(`📜 Signed canon ${doc.kind} ${cid}`)
    return { cid, doc }
  }

  // ---- admission ----

  // The canon's held documents as the log lists them, counted as this server follows the canon (countCanon): the
  // followed line, its end (`tip`) and what each version is followed by
  const heldIndex = async (canon) => {
    const held = await store.list({ canon })
    // A log line written without these fields takes them from the document
    for (const e of held.filter((x) => x.seq === undefined || (x.kind === 'version' && !Array.isArray(x.stewards)))) {
      const doc = (await store.get(e.cid))?.doc
      if (doc) Object.assign(e, { seq: doc.seq, prev: doc.prev, target: doc.target, stewards: doc.stewards, threshold: doc.threshold })
    }
    const sub = (await readSubs()).subscriptions[canon]
    const pin = pinOf(sub)
    const tree = countCanon(canon, held.map((e) => ({ cid: e.cid, doc: e })), { pin, checkpoint: sub?.checkpoint ?? pin })
    return { held, byCid: new Map(held.map((e) => [e.cid, e])), sub, tree, pinned: Boolean(tree?.pinDoc), pinMissing: Boolean(pin) && !tree?.pinDoc }
  }

  // Whether a verified version may be kept for `canon`, and which held versions it replaces. It follows a version on
  // the followed line and is signed by a steward of that version. If it counts (with the approvals that came with it,
  // `support`) it is kept, at most two per steward after each version (two from one key are evidence of a fork); one
  // that does not count yet is kept only after the end of the line, one per steward, a newer one replacing that
  // steward's. Nothing that follows a version off the line is kept: a branch is its first version. A version the
  // owner asked for by CID (`owner`) is kept beyond the per-steward limits and replaces nothing; one on the way to a
  // version the owner chose to follow (`chosen`) only has to follow a held version, signed by one of its stewards.
  const admitVersion = async (canon, cid, doc, { support = [], owner = false, chosen = false } = {}) => {
    const { held, byCid, tree, pinned } = await heldIndex(canon)
    const prev = byCid.get(doc.prev)
    if (!prev || prev.kind !== 'version' || prev.seq !== doc.seq - 1) throw new HttpError(400, `Version ${cid} follows a version that is not held`)
    if (!prev.stewards.includes(doc.author)) throw permanent(`Version ${cid} is signed by a key that is not a steward of the version it follows`)
    if (chosen) return []
    if (!tree?.lineSet.has(doc.prev)) {
      if (!tree?.counted.has(doc.prev)) throw structural(400, `Version ${cid} follows a version that does not count yet`)
      throw structural(400, pinned ? `Version ${cid} does not follow the version this server follows or one counted after it` : `Version ${cid} follows a branch: choose it to see more of it`)
    }
    const signers = new Set([doc.author, ...support.filter((a) => a.kind === 'approve' && a.target === cid).map((a) => a.author)])
    const counts = [...signers].filter((k) => prev.stewards.includes(k)).length >= prev.threshold
    // Not structural: its approvals may come later in the same sync (fetchWithDependencies)
    if (!counts && doc.prev !== tree.tip.cid) throw new HttpError(400, `Version ${cid} waits for approvals, and only versions after the current one wait here`)
    if (owner) return []
    const theirs = held.filter((e) => e.kind === 'version' && e.prev === doc.prev && e.author === doc.author && e.cid !== cid && e.origin !== 'requested')
    const waiting = theirs.filter((e) => !tree.counted.has(e.cid)).map((e) => e.cid)
    if (theirs.filter((e) => tree.counted.has(e.cid)).length >= 2) throw structural(409, `This key already signed two versions that count after version ${prev.seq}`)
    return waiting
  }

  // Whether a verified document may be kept for `canon`. Every one: it belongs to the canon and is not dated in the
  // future. A version: admitVersion (resolves the CIDs it replaces). An approval: of a held version, by a steward of
  // the version before it, not its own author (who signed it already), once per version and signer (resolves
  // 'duplicate' for another copy). A proposal: of a held version. Throws 400 (`permanent` when nothing here could
  // make it acceptable) or 409.
  const admit = async (canon, cid, doc, options) => {
    if (canonOf(doc, cid) !== canon) throw permanent(`Canon document ${cid} belongs to another canon`)
    if (Date.parse(doc.createdAt) > now().getTime() + MAX_SKEW_MS) throw new HttpError(400, `Canon document ${cid} is dated in the future (${doc.createdAt})`)
    if (doc.kind === 'version') return doc.seq === 1 ? [] : admitVersion(canon, cid, doc, options)
    const target = await store.get(doc.target)
    if (!target || target.doc.kind !== 'version' || canonOf(target.doc, doc.target) !== canon) throw new HttpError(400, `Canon ${doc.kind} ${cid} names a version that is not held`)
    if (doc.kind !== 'approve') return []
    const before = target.doc.seq === 1 ? target : await store.get(target.doc.prev)
    if (!before) throw new HttpError(400, `Approval ${cid} is of a version whose version before is not held`)
    if (!before.doc.stewards.includes(doc.author)) throw permanent(`Approval ${cid} is signed by a key that is not a steward`)
    if (doc.author === target.doc.author) throw permanent(`Approval ${cid} is by the version's own author, which counts for nothing`)
    if ((await store.list({ canon })).some((e) => e.kind === 'approve' && e.target === doc.target && e.author === doc.author)) return 'duplicate'
    return []
  }

  // Drops what the owner does not need to see: versions before the followed line (but the genesis and the forks the
  // owner chose a branch at, with each branch's first version), after a version off it, counted ones past two per
  // key after a version, waiting ones that do not follow the end of the line or past one per key, and approvals of
  // versions not kept (or that count for nothing, or repeat one held). A version the owner asked for by CID is kept
  // beyond the per-key limits.
  const prune = async (canon) => {
    const { held, byCid, sub, tree, pinMissing } = await heldIndex(canon)
    if (!tree || pinMissing) return 0
    const keep = new Set([canon, ...tree.line.map((v) => v.cid)])
    const requested = (v) => byCid.get(v.cid)?.origin === 'requested'
    const keepAfter = (after) => {
      const perKey = new Map()
      for (const v of [...after.filter((x) => tree.lineSet.has(x.cid)), ...after.filter((x) => !tree.lineSet.has(x.cid))]) {
        if (requested(v)) {
          keep.add(v.cid)
          continue
        }
        const n = (perKey.get(v.doc.author) ?? 0) + 1
        perKey.set(v.doc.author, n)
        if (n <= 2) keep.add(v.cid)
      }
      return perKey
    }
    for (const parent of tree.line) {
      const after = tree.childrenOf(parent.cid)
      const perKey = keepAfter(after.filter((x) => tree.lineSet.has(x.cid) || tree.counted.has(x.cid)))
      if (parent !== tree.tip) continue
      const waiting = new Set()
      for (const v of after.filter((x) => !tree.counted.has(x.cid)).reverse()) {
        if (!requested(v) && (waiting.has(v.doc.author) || (perKey.get(v.doc.author) ?? 0) >= 2)) continue
        waiting.add(v.doc.author)
        keep.add(v.cid)
      }
    }
    for (const { at } of sub?.chosen ?? []) {
      const fork = tree.byCidMap.get(at)
      if (!fork || tree.lineSet.has(at)) continue
      keep.add(at)
      keepAfter(tree.countedAfter(fork))
    }
    const signed = new Set()
    const approvalKept = (e) => {
      const target = byCid.get(e.target)
      const before = target && (target.seq === 1 ? target : byCid.get(target.prev))
      const key = `${e.target} ${e.author}`
      if (!keep.has(e.target) || !before?.stewards.includes(e.author) || e.author === target.author || signed.has(key)) return false
      signed.add(key)
      return true
    }
    const drop = held.filter((e) => (e.kind === 'version' && !keep.has(e.cid)) || (e.kind === 'approve' && !approvalKept(e)))
    for (const e of drop) await store.drop(e.cid)
    if (drop.length) console.log(`📜 Canon ${canon}: pruned ${drop.length} documents off the version followed`)
    return drop.length
  }

  // Keeps the canon's proposals that no held version accepts within the caps: per author (its oldest first), then
  // overall, dropping first from keys with no standing (not a steward of the followed or proposed version, no
  // accepted proposal), oldest first, so throwaway keys cannot push out the proposals of keys that have a record here
  const trimProposals = async (canon) => {
    const held = await store.list({ canon })
    const proposals = held.filter((e) => e.kind === 'propose')
    const authors = new Map()
    for (const e of proposals) authors.set(e.author, (authors.get(e.author) ?? 0) + 1)
    // Under both caps even counting accepted proposals: nothing to drop, and no version needs reading
    if (proposals.length <= openProposals && Math.max(0, ...authors.values()) <= proposalsPerAuthor) return
    const accepted = new Set()
    for (const e of held.filter((x) => x.kind === 'version')) for (const p of (await store.get(e.cid))?.doc.accepts ?? []) accepted.add(p)
    const state = await stateOf(canon)
    const standing = new Set([...currentStewards(state), ...proposals.filter((e) => accepted.has(e.cid)).map((e) => e.author)])
    const open = proposals.filter((e) => !accepted.has(e.cid)).sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
    const perAuthor = new Map()
    const drop = new Set()
    for (const e of [...open].reverse()) {
      const n = (perAuthor.get(e.author) ?? 0) + 1
      perAuthor.set(e.author, n)
      if (n > proposalsPerAuthor) drop.add(e.cid)
    }
    const kept = open.filter((e) => !drop.has(e.cid))
    const over = kept.length - openProposals
    if (over > 0) {
      const order = [...kept.filter((e) => !standing.has(e.author)), ...kept.filter((e) => standing.has(e.author))]
      for (const e of order.slice(0, over)) drop.add(e.cid)
    }
    for (const cid of drop) await store.drop(cid)
    if (drop.size) console.log(`📜 Canon ${canon}: dropped ${drop.size} proposals over the cap`)
  }

  // Stores an admitted document, dropping the versions it replaces (and their approvals)
  const storeDoc = async (canon, cid, bytes, doc, origin, options) => {
    const replaced = await admit(canon, cid, doc, options)
    if (replaced === 'duplicate') return
    const { added } = await store.add({ cid, bytes, origin: origin === 'received' && (options?.owner || options?.chosen) ? 'requested' : origin })
    if (replaced.length) {
      const gone = new Set(replaced)
      for (const e of (await store.list({ canon })).filter((x) => gone.has(x.cid) || (x.kind === 'approve' && gone.has(x.target)))) await store.drop(e.cid)
      // Not taken again from peers while the line ends where it does: the newer one stays
      noteRefused(canon, replaced, { structural: true }, await tipOf(canon))
    }
    if (added && doc.kind === 'propose') await trimProposals(canon)
    await offerToIpfs(cid, bytes)
  }
  const offerToIpfs = async (cid, bytes) => {
    if (!features.isEnabled('ipfs')) return
    const added = await ipfs.addDoc(bytes, cid).catch((err) => {
      console.log(`⚠️ Could not add canon document ${cid} to IPFS: ${err?.code || err?.message}`)
      return null
    })
    if (added && added !== cid) console.log(`⚠️ IPFS added canon document ${cid} as ${added}`)
  }

  // A document signed now by `author`; a field the format refuses is the caller's mistake (400)
  const sign = (author, fields, label) => {
    const signer = (message) => wallet.sign(author, message)
    try {
      return buildCanonDoc({ author, createdAt: now().toISOString(), ...fields }, signer)
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw new HttpError(400, `Invalid ${label}: ${err.message}`)
    }
  }

  // ---- fetching ----

  const selectedPeers = () => peers.list().filter((p) => PEER_TRUST.includes(p.trustLevel) && !/^relay:\/\//i.test(String(p.endpoint || '')))

  // A document's verified bytes by CID, from IPFS (when on) or the peers that hold it, not stored. `from` asks that
  // peer first; `budget` ({ left } bytes) is what the caller may still fetch.
  const fetchVerified = async (cid, { from, budget } = {}) => {
    if (budget && budget.left <= 0) throw Object.assign(new HttpError(502, 'This sync fetched as much from the peer as it may'), { budget: true })
    const tryPeer = async (peer) => {
      const answer = await fetchPeer(peer, DOC_PATH(cid), { raw: true, maxBytes: MAX_DOC_BYTES, timeout: PEER_TIMEOUT_MS })
      return answer?.ok && Buffer.isBuffer(answer.bytes) ? answer.bytes : null
    }
    const sources = [
      ...(from ? [() => tryPeer(from)] : []),
      ...(features.isEnabled('ipfs') ? [() => ipfs.getBlock(cid, { timeout: IPFS_TIMEOUT_MS, maxBytes: MAX_DOC_BYTES }).catch(() => null)] : []),
      ...selectedPeers().filter((p) => p.serverId !== from?.serverId).map((p) => () => tryPeer(p))
    ]
    let invalid = null
    for (const source of sources) {
      const bytes = await source()
      if (!bytes) continue
      if (budget) budget.left -= bytes.length
      const verified = verifyCanonDoc(bytes, cid)
      if (verified.ok) return { bytes, doc: verified.doc }
      invalid = verified.error
    }
    if (invalid) throw permanent(`Not a valid canon document: ${invalid}`)
    throw new HttpError(502, `Could not fetch canon document ${cid} from IPFS or any peer`)
  }

  // A document and what it depends on (the versions back along prev, from the one a proposal or approval names, to
  // one held or the genesis), checked step by step as the walk goes (each version a version of the canon, followed by
  // the one after it, which one of its stewards signed; at most MAX_WALK versions and MAX_WALK_BYTES), so a bad chain
  // stops at its first bad version, then stored oldest first so every one is admitted after the version it follows.
  // The version an approval names is admitted with that approval, and with the other approvals of it in `support`
  // (target CID -> [{ cid, bytes, doc }], kept by the caller across a sync), so a version that counts only with them
  // is not refused for arriving before them. `owner`: the owner asked for this document; `chosen`: the owner chose
  // to follow it (admitVersion). Otherwise (`tip`: where the followed line ends) a walk stops at a document refused
  // before, and a refusal is remembered for every document of the chain not stored.
  const fetchWithDependencies = async (cid, { from, canon: expected, owner = false, chosen = false, support = null, budget = null, tip = null } = {}) => {
    const held = await store.get(cid)
    if (held) {
      const canon = canonOf(held.doc, cid)
      if (expected && canon !== expected) throw permanent(`Canon document ${cid} belongs to another canon`)
      return { cid, kind: held.doc.kind, canon }
    }
    const first = await fetchVerified(cid, { from, budget })
    const canon = canonOf(first.doc, cid)
    if (expected && canon !== expected) throw permanent(`Canon document ${cid} belongs to another canon`)
    const remembered = !owner && !chosen
    const chain = [{ cid, ...first }]
    const refuse = (err) => {
      if (remembered) noteRefused(canon, chain.map((d) => d.cid), err, tip)
      return err
    }
    const before = (doc) => (doc.kind !== 'version' ? doc.target : doc.seq === 1 ? null : doc.prev)
    let bytes = first.bytes.length
    for (let next = before(first.doc); next && !(await store.has(next));) {
      if (remembered && isRefused(canon, next, tip)) throw refuse(Object.assign(new HttpError(400, `Canon document ${cid} follows ${next}, which was refused`), { permanent: refused.has(refusedKeys(canon, next)[0]), structural: true }))
      if (chain.length > MAX_WALK || bytes > MAX_WALK_BYTES) throw refuse(structural(502, `Canon ${canon} goes back more than this server walks from ${cid}`))
      const got = await fetchVerified(next, { from, budget }).catch((err) => {
        throw err?.permanent ? refuse(err) : err
      })
      bytes += got.bytes.length
      if (got.doc.kind !== 'version' || canonOf(got.doc, next) !== canon) throw refuse(permanent(`Canon document ${next} is not a version of canon ${canon}`))
      const after = chain[chain.length - 1].doc
      if (after.kind === 'version' && after.seq !== got.doc.seq + 1) throw refuse(permanent(`Canon version ${chain[chain.length - 1].cid} does not follow ${next} by one`))
      if (after.kind === 'version' && !got.doc.stewards.includes(after.author)) throw refuse(permanent(`Version ${chain[chain.length - 1].cid} is signed by a key that is not a steward of the version it follows`))
      chain.push({ cid: next, ...got })
      next = before(got.doc)
    }
    const approval = first.doc.kind === 'approve' ? chain[0] : null
    const backing = approval ? [approval, ...(support?.get(approval.doc.target) ?? []).filter((x) => x.cid !== cid)] : []
    if (approval && chain.length > 1 && support) {
      const total = [...support.values()].reduce((n, list) => n + list.length, 0)
      if (total < MAX_SUPPORT) support.set(approval.doc.target, backing)
    }
    const order = [...chain].reverse()
    for (const [i, d] of order.entries()) {
      if (d === approval) continue
      await storeDoc(canon, d.cid, d.bytes, d.doc, 'received', { owner, chosen, support: d.cid === approval?.doc.target ? backing.map((x) => x.doc) : [] }).catch((err) => {
        // Every document of the chain from this one on depends on it
        if (remembered) noteRefused(canon, order.slice(i).map((x) => x.cid), err, tip)
        throw err
      })
      if (d.cid !== approval?.doc.target) continue
      // The approvals it was admitted with
      for (const x of backing.filter((y) => y !== approval)) await storeDoc(canon, x.cid, x.bytes, x.doc, 'received').catch(() => null)
      support?.delete(d.cid)
    }
    if (approval) await storeDoc(canon, approval.cid, approval.bytes, approval.doc, 'received', { owner })
    return { cid, kind: first.doc.kind, canon }
  }

  // Where the canon's followed line ends here, for keying refusals that hold until it moves
  const tipOf = async (canon) => (await heldIndex(canon)).tree?.tip?.cid ?? null

  // Every document of the canon the chosen peers hold that is not held here, a page of CIDs at a time, each fetched
  // with what it depends on (from that peer first, at most MAX_PEER_BYTES from one peer) and admitted for this canon
  // only; then what is not needed goes
  const gather = async (canon) => {
    await loadRefused()
    let fetched = 0
    const problems = []
    const support = new Map()
    let tip = await tipOf(canon)
    for (const peer of selectedPeers()) {
      const budget = { left: MAX_PEER_BYTES }
      for (let offset = 0, seen = 0; offset !== null && seen < MAX_DOCS_PER_PEER && budget.left > 0;) {
        const answer = await fetchPeer(peer, `${DOCS_PATH(canon)}?offset=${offset}`, { timeout: PEER_TIMEOUT_MS, maxBytes: 262144 })
        if (!answer?.ok || answer.data?.success !== true || !Array.isArray(answer.data.docs)) break
        const page = answer.data.docs.filter(isRecordCid).slice(0, DOCS_PAGE)
        seen += page.length
        for (const cid of page) {
          if (budget.left <= 0) break
          if (isRefused(canon, cid, tip) || (await store.has(cid))) continue
          const got = await fetchWithDependencies(cid, { from: peer, canon, support, budget, tip }).catch((err) => {
            if (!err?.budget) problems.push(`${cid}: ${err.message}`)
            return null
          })
          if (!got) continue
          fetched++
          tip = await tipOf(canon)
        }
        const next = answer.data.next
        offset = Number.isInteger(next) && next > offset && page.length ? next : null
      }
      if (budget.left <= 0) problems.push(`${peer.serverId}: stopped after ${MAX_PEER_BYTES} bytes`)
    }
    if (problems.length) console.log(`⚠️ Canon ${canon}: ${problems.length} documents from peers could not be taken (${problems.slice(0, 3).join('; ')})`)
    await saveRefused()
    await prune(canon)
    return { fetched }
  }

  // ---- state ----

  // The canon as this server follows it: from the subscription's pin (none: no head, only a proposed one)
  const stateOf = async (canon) => {
    assertCid(canon)
    if (!(await store.has(canon))) throw new HttpError(404, 'Canon not found on this server')
    const sub = (await readSubs()).subscriptions[canon]
    return resolveCanon(canon, await store.docsOf(canon), { pin: pinOf(sub), checkpoint: sub?.checkpoint ?? pinOf(sub), chosen: sub?.chosen })
  }

  const requireHead = (state) => {
    if (state.head) return state.head
    if (state.proposedHead) throw new HttpError(409, 'Choose the version of this canon you follow first')
    throw new HttpError(409, 'This canon has no version that its stewards signed yet')
  }

  // Records the followed head as the last accepted version, once it moved past the pin (never while forked), and
  // prunes the history before it
  const advance = async (canon) => {
    const state = await stateOf(canon)
    if (!state.head || state.forked) return state
    let moved = false
    await updateSubs((subs) => {
      if (subs[canon] && subs[canon].lastHead !== state.head.cid) {
        subs[canon].lastHead = state.head.cid
        moved = true
      }
    })
    if (moved) await prune(canon)
    return state
  }

  // Pins a canon not followed yet at its genesis, once the genesis counts (a canon started or approved here)
  const pinGenesis = async (canon) => {
    if (!resolveCanon(canon, await store.docsOf(canon)).versions.some((v) => v.cid === canon && v.counted)) return
    await updateSubs((subs) => {
      if (!pinOf(subs[canon])) subs[canon] = { ...(subs[canon] ?? newSub(canon)), checkpoint: canon, lastHead: canon }
    })
  }

  // ---- steward and proposer actions ----

  const createCanon = async ({ name, description = null, stewards, threshold = 1, records = [], note = null } = {}) => {
    const author = requireSigner()
    const list = stewards === undefined ? [author] : stewards
    if (!Array.isArray(list) || !list.includes(author)) throw new HttpError(400, 'The stewards must include your own key, which signs the first version')
    const problem = recordListProblem('records', records, MAX_RECORDS)
    if (problem) throw new HttpError(400, problem)
    const kept = await keepOwn(sign(author, { kind: 'version', seq: 1, prev: null, name, description: description || null, stewards: [...new Set(list)], threshold, records, accepts: [], note: note || null }, 'canon'))
    await pinGenesis(kept.cid)
    return kept
  }

  // Of the open proposals, those named in `accepts` (each must be an open proposal of this canon)
  const acceptedProposals = (state, accepts) => accepts.map((cid) => {
    const proposal = state.proposals.find((p) => p.cid === cid)
    if (!proposal) throw new HttpError(400, `Proposal ${cid} is not held for this canon`)
    if (proposal.status !== 'open') throw new HttpError(400, `Proposal ${cid} was already accepted`)
    return proposal
  })

  // A version that follows the current one, signed by this server's steward key. Fields left out keep the current
  // version's; records left out are the current ones with the accepted proposals applied.
  const draftVersion = async (canon, changes = {}) => {
    requireSigner()
    const state = await stateOf(canon)
    const head = requireHead(state)
    const author = stewardKey(head.stewards)
    if (!author) throw new HttpError(403, 'Only a steward of the current version can draft the next one')
    const signedSibling = state.versions.find((v) => v.status === 'pending' && v.prev === head.cid && v.signers.includes(author))
    if (signedSibling) throw new HttpError(409, `You already signed version ${signedSibling.cid}, which follows the same version: approve or replace it, never both`)
    const accepts = changes.accepts ?? []
    if (!Array.isArray(accepts) || !accepts.every(isRecordCid)) throw new HttpError(400, 'accepts must be a list of proposal CIDs')
    const proposals = acceptedProposals(state, [...new Set(accepts)])
    if (changes.stewards !== undefined && !Array.isArray(changes.stewards)) throw new HttpError(400, 'stewards must be a list of public keys')
    const records = changes.records ?? applyProposals(head.records, proposals)
    const problem = recordListProblem('records', records, MAX_RECORDS)
    if (problem) throw new HttpError(400, problem)
    const next = {
      name: changes.name ?? head.name,
      description: changes.description === undefined ? head.description : changes.description || null,
      stewards: changes.stewards === undefined ? head.stewards : [...new Set(changes.stewards)],
      threshold: changes.threshold ?? head.threshold,
      records
    }
    const same = JSON.stringify(next) === JSON.stringify({ name: head.name, description: head.description, stewards: head.stewards, threshold: head.threshold, records: head.records })
    if (same && !proposals.length) throw new HttpError(400, 'Nothing changes from the current version')
    const kept = await keepOwn(sign(author, { kind: 'version', canon, seq: head.seq + 1, prev: head.cid, ...next, accepts: proposals.map((p) => p.cid), note: changes.note || null }, 'version'))
    await advance(canon)
    return kept
  }

  // An approval of a pending version (one that follows the current version, or the genesis while it lacks signatures)
  const approveVersion = async (canon, versionCid) => {
    requireSigner()
    assertCid(versionCid, 'version')
    const state = await stateOf(canon)
    const version = state.versions.find((v) => v.cid === versionCid)
    if (!version) throw new HttpError(404, 'Version not found for this canon')
    if (version.status !== 'pending') throw new HttpError(409, `This version is ${version.status}, not waiting for approval`)
    if (!state.head && versionCid !== canon) requireHead(state)
    const genesis = state.versions.find((v) => v.cid === canon)
    const stewards = state.head ? state.head.stewards : genesis.stewards
    const author = stewardKey(stewards)
    if (!author) throw new HttpError(403, 'Only a steward of the version before can approve this one')
    if (version.signers.includes(author)) throw new HttpError(409, 'You already signed this version')
    const sibling = state.versions.find((v) => v.cid !== versionCid && v.status === 'pending' && v.prev === version.prev && v.signers.includes(author))
    if (sibling) throw new HttpError(409, `You already signed version ${sibling.cid}, which follows the same version: one steward signs one of them`)
    const kept = await keepOwn(sign(author, { kind: 'approve', canon, target: versionCid, note: null }, 'approval'))
    // A steward who signs a genesis not followed here yet follows it from then on, once it counts
    if (versionCid === canon) await pinGenesis(canon)
    await advance(canon)
    return kept
  }

  const propose = async (canon, { add = [], remove = [], note = null } = {}) => {
    const author = requireSigner()
    const state = await stateOf(canon)
    const head = requireHead(state)
    for (const [field, list] of [['add', add], ['remove', remove]]) {
      const problem = recordListProblem(field, list, MAX_LIST)
      if (problem) throw new HttpError(400, problem)
    }
    const present = add.filter((c) => head.records.includes(c))
    if (present.length) throw new HttpError(400, `Already in the canon: ${present.join(', ')}`)
    const absent = remove.filter((c) => !head.records.includes(c))
    if (absent.length) throw new HttpError(400, `Not in the canon: ${absent.join(', ')}`)
    return keepOwn(sign(author, { kind: 'propose', canon, target: head.cid, add, remove, note: note || null }, 'proposal'))
  }

  // A canon document someone sent (a proposal, an approval, a version), fetched with what it depends on
  const importDoc = async (cid) => {
    assertCid(cid, 'canon document')
    if (!features.isEnabled('federation')) throw new HttpError(409, 'The federation feature is off.')
    return fetchWithDependencies(cid, { owner: true })
  }

  // ---- subscriptions ----

  // Subscribes at a checkpoint: `head`, a counted version of the canon the owner confirmed, else the pin kept from
  // an earlier subscription. With neither, nothing is subscribed: the answer proposes a version for the owner to
  // confirm ({ confirm: true, proposed, forked, forks }).
  const subscribe = async (cid, { mode = 'review', head } = {}) => {
    if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`)
    if (head !== undefined && head !== null && !isRecordCid(head)) throw new HttpError(400, 'head must be a version CID')
    const { canon } = await importDoc(cid)
    const existing = (await readSubs()).subscriptions[canon]
    if (!head && !pinOf(existing)) {
      await gather(canon)
      const state = await stateOf(canon)
      if (!state.proposedHead) throw new HttpError(409, 'No version of this canon has its stewards\' signatures yet')
      return { canon, confirm: true, proposed: state.proposedHead, forked: state.forked, forks: state.forks }
    }
    const fork = head ? await checkFollowable(canon, head) : null
    await updateSubs((subs) => {
      const current = subs[canon]
      if (!current?.active && Object.values(subs).filter((s) => s.active).length >= MAX_ACTIVE) {
        throw new HttpError(409, `At most ${MAX_ACTIVE} canons can be subscribed at once`)
      }
      const at = now().toISOString()
      const base = current ?? newSub(canon)
      subs[canon] = {
        ...base,
        active: true,
        mode,
        subscribedAt: current?.active ? current.subscribedAt : at,
        unsubscribedAt: null,
        ...(head && { checkpoint: head, lastHead: head, chosen: withChoice(base.chosen, fork) }),
        history: [...base.history, { at, action: current?.active ? 'mode' : 'subscribe', mode, ...(head && { version: head }) }].slice(-MAX_HISTORY)
      }
    })
    const checkpoint = head ?? pinOf(existing)
    console.log(`📜 Subscribed to canon ${canon} (${mode}) at version ${checkpoint}`)
    const sync = await syncCanon(canon).catch((err) => ({ error: err.message }))
    return { canon, mode, checkpoint, sync }
  }

  // A version the owner may follow: fetched with the versions back to one held (each checked as the walk goes, and
  // kept even off the followed line, so a choice can always be changed), and counted by the stewards of the version
  // before it (the genesis by its own). Resolves the fork the choice settles, or null: the nearest version before it
  // with more than one counted version after it, and the branch toward the chosen version.
  const checkFollowable = async (canon, version) => {
    await fetchWithDependencies(version, { canon, chosen: true })
    const docs = await store.docsOf(canon)
    const target = docs.find((d) => d.cid === version)
    if (target?.doc.kind !== 'version') throw new HttpError(400, 'That is not a version of this canon')
    const tree = countCanon(canon, docs, { pin: target.doc.prev, checkpoint: target.doc.prev })
    if (!tree?.counted.has(version)) throw new HttpError(400, 'That version is not one its stewards signed enough to count')
    for (let branch = target, at = tree.byCidMap.get(target.doc.prev); at; branch = at, at = at.doc.prev ? tree.byCidMap.get(at.doc.prev) : null) {
      if (tree.countedAfter(at).length > 1) return { at: at.cid, branch: branch.cid }
    }
    return null
  }
  const withChoice = (chosen, fork) => (fork ? [...chosen.filter((c) => c.at !== fork.at), fork].slice(-MAX_HISTORY) : chosen)

  // Follows a version (a branch of a fork, or the proposed head of a canon not followed yet): the pin moves there
  const follow = async (canon, version) => {
    assertCid(canon)
    assertCid(version, 'version')
    if (!(await store.has(canon))) throw new HttpError(404, 'Canon not found on this server')
    const fork = await checkFollowable(canon, version)
    let active = false
    await updateSubs((subs) => {
      const base = subs[canon] ?? newSub(canon)
      active = base.active
      subs[canon] = { ...base, checkpoint: version, lastHead: version, chosen: withChoice(base.chosen, fork), history: [...base.history, { at: now().toISOString(), action: 'follow', version }].slice(-MAX_HISTORY) }
    })
    console.log(`📜 Canon ${canon}: following version ${version}`)
    await prune(canon)
    // The branch is fetched forward from peers now: nothing after its first version was kept before
    if (active) return { canon, pin: version, sync: await syncCanon(canon).catch((err) => ({ error: err.message })) }
    if (features.isEnabled('federation')) await gather(canon).catch((err) => console.log(`⚠️ Canon ${canon}: could not fetch the branch followed: ${err.message}`))
    await advance(canon)
    return { canon, pin: version, sync: null }
  }

  const unsubscribe = async (canon) => {
    assertCid(canon)
    let found = false
    await updateSubs((subs) => {
      const sub = subs[canon]
      if (!sub?.active) return
      found = true
      const at = now().toISOString()
      subs[canon] = { ...sub, active: false, unsubscribedAt: at, history: [...sub.history, { at, action: 'unsubscribe' }].slice(-MAX_HISTORY) }
    })
    if (!found) throw new HttpError(404, 'Not subscribed to this canon')
    console.log(`📜 Unsubscribed from canon ${canon}: its memories leave recall and stay in the graph`)
    return { canon, active: false }
  }

  const setMode = async (canon, mode) => {
    assertCid(canon)
    if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`)
    let found = false
    await updateSubs((subs) => {
      const sub = subs[canon]
      if (!sub?.active) return
      found = true
      subs[canon] = { ...sub, mode, history: [...sub.history, { at: now().toISOString(), action: 'mode', mode }].slice(-MAX_HISTORY) }
    })
    if (!found) throw new HttpError(404, 'Not subscribed to this canon')
    return { canon, mode }
  }

  // The memory scopes chat recalls besides its own: one per active subscription
  const recallScopes = async () => Object.values((await readSubs()).subscriptions).filter((s) => s.active).map((s) => canonScope(s.canon))

  // What an import failure means for the entry: settled refusals are not retried, anything else is
  const failureOutcome = (err) => {
    if (err?.status === 400) return 'invalid'
    if (err?.status === 409 && /blocked/i.test(err.message)) return 'blocked'
    return 'error'
  }

  // The canon's current records against the memories in its scope: a memory whose record left the canon is marked
  // (out of recall), one whose record came back is unmarked, and records with no memory yet are brought in
  const applyMembership = async (canon, state, sub) => {
    const scope = canonScope(canon)
    const listed = state.head?.records ?? []
    const listedSet = new Set(listed)
    const changes = { removed: 0, restored: 0, imported: [] }
    if (!state.head) return { ...changes, note: 'Choose the version of this canon you follow' }
    if (!(await graph.isAvailable())) return { ...changes, note: 'The memory graph is not connected' }
    const memories = await graph.canonMemories(scope)
    const removed = memories.filter((m) => m.root && !listedSet.has(m.root) && !m.removedAt).map((m) => m.root)
    const restored = memories.filter((m) => m.root && listedSet.has(m.root) && m.removedAt).map((m) => m.root)
    if (removed.length) await graph.setCanonRemoved(scope, removed, now().toISOString())
    if (restored.length) await graph.setCanonRemoved(scope, restored, null)
    changes.removed = removed.length
    changes.restored = restored.length

    const present = new Set(memories.map((m) => m.root))
    const todo = listed.filter((cid) => !present.has(cid) && !SETTLED.has(sub.entries[cid]?.outcome)).slice(0, IMPORTS_PER_SYNC)
    const name = state.head?.name ?? canon.slice(0, 12)
    for (const cid of todo) {
      const result = await importer.importForCanon(cid, { canon, name, auto: sub.mode === 'auto' }).catch((err) => {
        if (err?.status === 503 || (err?.status === 409 && /feature is off/.test(err.message))) throw err
        return { cid, outcome: failureOutcome(err), error: err.message }
      })
      changes.imported.push(result)
    }
    return changes
  }

  // Gather the canon's documents from peers, resolve it, and (while subscribed) bring its records in line
  const syncCanon = async (canon) => {
    assertCid(canon)
    if (!features.isEnabled('federation')) throw new HttpError(409, 'The federation feature is off.')
    const { fetched } = await gather(canon)
    const state = await stateOf(canon)
    const sub = (await readSubs()).subscriptions[canon]
    let membership = null
    let error = null
    if (sub?.active) {
      membership = await applyMembership(canon, state, sub).catch((err) => {
        error = err.message
        return null
      })
    }
    if (sub) {
      await updateSubs((subs) => {
        const entry = subs[canon]
        if (!entry) return
        entry.lastSync = now().toISOString()
        if (state.head && !state.forked) entry.lastHead = state.head.cid
        entry.error = error ?? (state.forked ? `Forked: following version ${state.head?.seq ?? '?'} until you choose a branch` : null) ?? membership?.note ?? null
        for (const r of membership?.imported ?? []) {
          entry.entries[r.cid] = { outcome: r.outcome, at: now().toISOString(), ...(r.memoryId && { memoryId: r.memoryId }), ...(r.inboxId && { inboxId: r.inboxId }), ...(r.error && { error: String(r.error).slice(0, 200) }) }
        }
      })
      await prune(canon)
    }
    const imported = membership?.imported ?? []
    console.log(`📜 Canon ${canon}: ${fetched} documents fetched, version ${state.head?.seq ?? 'none'}${state.forked ? ' (forked: held)' : ''}${membership ? `, ${imported.length} records tried, ${membership.removed} left recall, ${membership.restored} came back` : ''}${error ? `, error: ${error}` : ''}`)
    return { canon, fetched, head: state.head?.cid ?? null, seq: state.head?.seq ?? null, forked: state.forked, ...(membership && { removed: membership.removed, restored: membership.restored, imported }), ...(error && { error }) }
  }

  const runOnce = async ({ signal } = {}) => {
    const results = []
    for (const sub of Object.values((await readSubs()).subscriptions).filter((s) => s.active)) {
      if (signal?.aborted) break
      results.push(await syncCanon(sub.canon).catch((err) => ({ canon: sub.canon, error: err.message })))
    }
    return { canons: results }
  }

  // ---- views ----

  const summaryOf = (state, sub) => {
    const shown = state.head ?? state.proposedHead ?? state.versions[0]
    return {
      canon: state.canon,
      name: shown?.name ?? null,
      description: shown?.description ?? null,
      seq: state.head?.seq ?? null,
      head: state.head?.cid ?? null,
      followed: Boolean(state.head),
      proposedHead: state.head || !state.proposedHead ? null : { cid: state.proposedHead.cid, seq: state.proposedHead.seq },
      checkpoint: sub?.checkpoint ?? null,
      stewards: currentStewards(state),
      threshold: shown?.threshold ?? null,
      records: state.head?.records.length ?? 0,
      pending: state.versions.filter((v) => v.status === 'pending').length,
      openProposals: state.proposals.filter((p) => p.status === 'open').length,
      forked: state.forked,
      forks: state.forks.length,
      steward: Boolean(stewardKey(currentStewards(state))),
      subscription: sub?.subscribedAt ? { active: sub.active, mode: sub.mode, subscribedAt: sub.subscribedAt, unsubscribedAt: sub.unsubscribedAt, lastSync: sub.lastSync, error: sub.error } : null
    }
  }

  const list = async () => {
    const subs = (await readSubs()).subscriptions
    const canons = new Set([...(await store.canons()), ...Object.keys(subs)])
    const out = []
    for (const canon of canons) {
      if (!(await store.has(canon))) continue
      out.push(summaryOf(resolveCanon(canon, await store.docsOf(canon), { pin: pinOf(subs[canon]), checkpoint: subs[canon]?.checkpoint ?? pinOf(subs[canon]), chosen: subs[canon]?.chosen }), subs[canon]))
    }
    out.sort((a, b) => Number(Boolean(b.subscription?.active)) - Number(Boolean(a.subscription?.active)) || Number(b.steward) - Number(a.steward) || String(a.name).localeCompare(String(b.name)))
    return { ...availability(), maxActive: MAX_ACTIVE, weighers: listProposalWeighers(), canons: out }
  }

  const view = async (canon) => {
    const state = await stateOf(canon)
    const sub = (await readSubs()).subscriptions[canon]
    const weights = await weighProposals(state.proposals, { canon })
    const signer = stewardKey(currentStewards(state))
    return {
      ...summaryOf(state, sub),
      signer,
      scope: canonScope(canon),
      weighers: listProposalWeighers(),
      versions: state.versions,
      forkPoints: state.forks,
      earlierForks: state.earlierForks,
      pinMissing: state.pinMissing,
      proposals: state.proposals.map((p) => ({ ...p, weights: weights.get(p.cid) ?? {} })),
      entries: sub ? Object.fromEntries(Object.entries(sub.entries)) : {},
      history: sub?.history ?? []
    }
  }

  // ---- peer routes ----

  // A page of the CIDs held for a canon, in the order they arrived: { docs, next } (next null on the last page)
  const docsFor = async (canon, offset = 0) => {
    if (!isRecordCid(canon)) return { docs: [], next: null }
    const all = (await store.list({ canon })).map((e) => e.cid)
    const from = Number.isInteger(offset) && offset > 0 ? offset : 0
    return { docs: all.slice(from, from + DOCS_PAGE), next: from + DOCS_PAGE < all.length ? from + DOCS_PAGE : null }
  }
  const docBytes = async (cid) => (isRecordCid(cid) ? (await store.get(cid))?.bytes ?? null : null)

  return { availability, createCanon, draftVersion, approveVersion, propose, importDoc, subscribe, follow, unsubscribe, setMode, recallScopes, syncCanon, runOnce, list, view, docsFor, docBytes }
}

// The graph reads and writes of canons, on Neo4j: the memories in a canon's scope and the mark of a record the
// canon no longer lists
const neo4jCanonGraph = () => {
  const { getNeo4jService } = require('../../neo4j-service')
  return {
    isAvailable: () => getNeo4jService().isAvailable(),
    canonMemories: async (scope) => {
      const rows = await getNeo4jService().read('MATCH (m:Memory {scope: $scope}) RETURN m.id AS id, m.recordRoot AS root, m.canonRemovedAt AS removedAt', { scope })
      return rows.map((r) => ({ id: r.id, root: r.root || null, removedAt: r.removedAt || null }))
    },
    // `at` null takes the mark off
    setCanonRemoved: async (scope, roots, at) => {
      await getNeo4jService().write('MATCH (m:Memory {scope: $scope}) WHERE m.recordRoot IN $roots SET m.canonRemovedAt = $at', { scope, roots, at })
    }
  }
}

let shared = null
let jobId = null
const getCanonService = () => {
  if (shared) return shared
  const walletService = require('../../wallet/wallet-service')
  const { defaultSigningWallet } = require('../memory-signing-service')
  const { getFeatureRegistry } = require('../../feature-registry')
  const ipfsService = require('../../ipfs-service')
  const { getFederationService } = require('../federation-service')
  const { peerRequest } = require('../peer-http')
  const { getCanonStore } = require('./canon-store')
  shared = createCanonService({
    store: getCanonStore(),
    wallet: {
      author: defaultSigningWallet,
      holds: (address) => walletService.getWalletGroups().some((group) => group.addresses.some((a) => a.publicKey === address)),
      sign: (author, message) => {
        const result = walletService.signMessage(author, message)
        if (!result.success) throw new HttpError(409, `The wallet could not sign the canon document: ${result.error}`)
        return result.signature
      }
    },
    ipfs: {
      getBlock: ipfsService.getBlock,
      addDoc: async (bytes, cid) => (await ipfsService.pinBuffer(bytes, { name: `canon-${cid}`, type: 'canon', source: 'void-canon' }, { cidV1Raw: true })).cid
    },
    peers: { list: () => getFederationService().listPeers() },
    fetchPeer: (peer, path, options) => peerRequest(peer.endpoint, path, { ...options, signedBy: getFederationService(), audience: peer.serverId }),
    importer: { importForCanon: (cid, options) => require('../records/record-import').getRecordImporter().importForCanon(cid, options) },
    graph: neo4jCanonGraph(),
    features: getFeatureRegistry()
  })
  return shared
}

// The scheduled sync of subscribed canons, started with federation
const start = () => {
  if (jobId) return
  const { getScheduler } = require('../../scheduler')
  jobId = getScheduler().register({
    id: JOB_ID,
    name: 'Sync subscribed canons',
    owner: 'core',
    feature: 'federation',
    schedule: { type: 'interval', everyMs: JOB_EVERY_MS },
    run: (ctx) => getCanonService().runOnce({ signal: ctx.signal })
  }).id
}
const stop = () => {
  if (!jobId) return
  require('../../scheduler').getScheduler().unregister(jobId)
  jobId = null
}

// The memory scopes of the canons the owner subscribes to, for chat recall; none when they cannot be read
const canonRecallScopes = () => getCanonService().recallScopes().catch((err) => {
  console.log(`⚠️ Could not read canon subscriptions for recall: ${err.message}`)
  return []
})

module.exports = { createCanonService, getCanonService, canonRecallScopes, applyProposals, start, stop, JOB_ID }
