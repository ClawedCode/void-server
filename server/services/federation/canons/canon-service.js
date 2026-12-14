// Canons (ADR 0028): signed curation lists of published records that anyone can publish and any server can subscribe
// to. This service signs canon documents with this server's wallet (create, draft a version, approve, propose),
// fetches and stores other people's (by CID, and from peers that hold them), keeps the owner's subscriptions, and
// brings a subscribed canon's records in through the record importer: held in the memory inbox under the canon's
// scope (or approved at once when the owner chose that for the subscription), never trusted beyond that.
//
// Subscriptions live in data/federation/canon-subscriptions.json (beside the append-only canon store, which a
// snapshot restore never rewrites; this file is ordinary state):
// { subscriptions: { [canon]: { canon, active, mode, subscribedAt, unsubscribedAt, history: [{ at, action, mode? }],
//   lastSync, lastHead, error, entries: { [record]: { outcome, at, memoryId?, inboxId? } } } } }
// Unsubscribing keeps the entry (active false): nothing is deleted, the canon's memories only leave recall.
const { HttpError } = require('../../../lib/http-error')
const { readJson, updateJson } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { isRecordCid, isPlainObject } = require('../records/record-format')
const { buildCanonDoc, verifyCanonDoc, canonOf, canonScope, MAX_RECORDS, MAX_LIST, MAX_DOC_BYTES } = require('./canon-format')
const { resolveCanon } = require('./canon-state')
const { weighProposals, listProposalWeighers } = require('./canon-weights')

const MODES = ['review', 'auto']
const MAX_ACTIVE = 8
const MAX_HISTORY = 50
// Records brought in per canon per sync; the rest wait for the next one
const IMPORTS_PER_SYNC = 25
// Documents taken from one peer's answer for one canon per sync, and versions walked back to the genesis
const MAX_DOCS_PER_PEER = 500
const MAX_WALK = 1000
const PEER_TIMEOUT_MS = 15000
const IPFS_TIMEOUT_MS = 15000
const DOCS_PATH = (canon) => `/api/federation/canons/${canon}/docs`
const DOC_PATH = (cid) => `/api/federation/canons/doc/${cid}`
const JOB_ID = 'federation-canon-sync'
const JOB_EVERY_MS = 21600000
const PEER_TRUST = ['verified', 'trusted']
// What an import outcome means for the next sync: these are settled and are not tried again
const SETTLED = new Set(['in-canon', 'local', 'own', 'withdrawn', 'not-root', 'decided', 'accepted', 'blocked', 'invalid'])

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
      lastSync: typeof sub.lastSync === 'string' ? sub.lastSync : null,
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

// The stewards who decide the canon's next change: the current version's, or the genesis's before it counts
const currentStewards = (state) => state.head?.stewards ?? state.versions[0]?.stewards ?? []

// A version's records after the accepted proposals: removals taken out, additions appended in order
const applyProposals = (records, proposals) => {
  const removed = new Set(proposals.flatMap((p) => p.remove))
  const out = records.filter((c) => !removed.has(c))
  for (const cid of proposals.flatMap((p) => p.add)) if (!out.includes(cid)) out.push(cid)
  return out
}

function createCanonService({ store, wallet, ipfs, peers, fetchPeer, importer, graph, features, file = dataPath('federation', 'canon-subscriptions.json'), now = () => new Date() }) {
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
    await store.add({ cid, bytes, origin: 'own' })
    await offerToIpfs(cid, bytes)
    console.log(`📜 Signed canon ${doc.kind} ${cid}`)
    return { cid, doc }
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

  // A document by CID: held, else from IPFS (when on), else from the peers that hold it. Verified, stored as received
  // and offered to IPFS. `from` asks that peer first.
  const fetchDoc = async (cid, { from } = {}) => {
    const held = await store.get(cid)
    if (held) return { cid, doc: held.doc }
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
      const verified = verifyCanonDoc(bytes, cid)
      if (!verified.ok) {
        invalid = verified.error
        continue
      }
      await store.add({ cid, bytes, origin: 'received' })
      await offerToIpfs(cid, bytes)
      return { cid, doc: verified.doc }
    }
    if (invalid) throw new HttpError(400, `Not a valid canon document: ${invalid}`)
    throw new HttpError(502, `Could not fetch canon document ${cid} from IPFS or any peer`)
  }

  // A document and what it depends on: the genesis, the version a proposal or approval names, and every version
  // back along prev to the genesis
  const fetchWithDependencies = async (cid, options) => {
    const first = await fetchDoc(cid, options)
    const canon = canonOf(first.doc, cid)
    if (canon !== cid) await fetchDoc(canon, options)
    let next = first.doc.kind === 'version' ? first.doc.prev : first.doc.target
    for (let steps = 0; next && next !== canon && steps < MAX_WALK; steps++) {
      const { doc } = await fetchDoc(next, options)
      if (canonOf(doc, next) !== canon) throw new HttpError(400, `Canon document ${next} belongs to another canon`)
      next = doc.kind === 'version' ? doc.prev : null
    }
    return { cid, kind: first.doc.kind, canon }
  }

  // Every document of the canon the chosen peers hold that is not held here, fetched from that peer (or IPFS)
  const gather = async (canon) => {
    let fetched = 0
    const problems = []
    for (const peer of selectedPeers()) {
      const answer = await fetchPeer(peer, DOCS_PATH(canon), { timeout: PEER_TIMEOUT_MS, maxBytes: 262144 })
      if (!answer?.ok || answer.data?.success !== true || !Array.isArray(answer.data.docs)) continue
      for (const cid of answer.data.docs.filter(isRecordCid).slice(0, MAX_DOCS_PER_PEER)) {
        if (await store.has(cid)) continue
        const got = await fetchDoc(cid, { from: peer }).catch((err) => {
          problems.push(`${cid}: ${err.message}`)
          return null
        })
        if (!got) continue
        if (canonOf(got.doc, cid) !== canon) {
          problems.push(`${cid}: belongs to another canon`)
          continue
        }
        fetched++
      }
    }
    if (problems.length) console.log(`⚠️ Canon ${canon}: ${problems.length} documents from peers could not be taken (${problems.slice(0, 3).join('; ')})`)
    return { fetched }
  }

  // ---- state ----

  const stateOf = async (canon) => {
    assertCid(canon)
    if (!(await store.has(canon))) throw new HttpError(404, 'Canon not found on this server')
    return resolveCanon(canon, await store.docsOf(canon))
  }

  const requireHead = (state) => {
    if (!state.head) throw new HttpError(409, 'This canon has no version that its stewards signed yet')
    return state.head
  }

  // ---- steward and proposer actions ----

  const createCanon = async ({ name, description = null, stewards, threshold = 1, records = [], note = null } = {}) => {
    const author = requireSigner()
    const list = stewards === undefined ? [author] : stewards
    if (!Array.isArray(list) || !list.includes(author)) throw new HttpError(400, 'The stewards must include your own key, which signs the first version')
    const problem = recordListProblem('records', records, MAX_RECORDS)
    if (problem) throw new HttpError(400, problem)
    return keepOwn(sign(author, { kind: 'version', seq: 1, prev: null, name, description: description || null, stewards: [...new Set(list)], threshold, records, accepts: [], note: note || null }, 'canon'))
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
    return keepOwn(sign(author, { kind: 'version', canon, seq: head.seq + 1, prev: head.cid, ...next, accepts: proposals.map((p) => p.cid), note: changes.note || null }, 'version'))
  }

  // An approval of a pending version (one that follows the current version, or the genesis while it lacks signatures)
  const approveVersion = async (canon, versionCid) => {
    requireSigner()
    assertCid(versionCid, 'version')
    const state = await stateOf(canon)
    const version = state.versions.find((v) => v.cid === versionCid)
    if (!version) throw new HttpError(404, 'Version not found for this canon')
    if (version.status !== 'pending') throw new HttpError(409, `This version is ${version.status}, not waiting for approval`)
    const genesis = state.versions.find((v) => v.cid === canon)
    const stewards = state.head ? state.head.stewards : genesis.stewards
    const author = stewardKey(stewards)
    if (!author) throw new HttpError(403, 'Only a steward of the version before can approve this one')
    if (version.signers.includes(author)) throw new HttpError(409, 'You already signed this version')
    const sibling = state.versions.find((v) => v.cid !== versionCid && v.status === 'pending' && v.prev === version.prev && v.signers.includes(author))
    if (sibling) throw new HttpError(409, `You already signed version ${sibling.cid}, which follows the same version: one steward signs one of them`)
    return keepOwn(sign(author, { kind: 'approve', canon, target: versionCid, note: null }, 'approval'))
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
    return fetchWithDependencies(cid)
  }

  // ---- subscriptions ----

  const subscribe = async (cid, { mode = 'review' } = {}) => {
    if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`)
    const { canon } = await importDoc(cid)
    await updateSubs((subs) => {
      const current = subs[canon]
      if (!current?.active && Object.values(subs).filter((s) => s.active).length >= MAX_ACTIVE) {
        throw new HttpError(409, `At most ${MAX_ACTIVE} canons can be subscribed at once`)
      }
      const at = now().toISOString()
      subs[canon] = {
        ...(current ?? { canon, entries: Object.create(null), history: [], lastSync: null, lastHead: null, error: null }),
        active: true,
        mode,
        subscribedAt: current?.active ? current.subscribedAt : at,
        unsubscribedAt: null,
        history: [...(current?.history ?? []), { at, action: current?.active ? 'mode' : 'subscribe', mode }].slice(-MAX_HISTORY)
      }
    })
    console.log(`📜 Subscribed to canon ${canon} (${mode})`)
    const sync = await syncCanon(canon).catch((err) => ({ error: err.message }))
    return { canon, mode, sync }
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
        entry.lastHead = state.head?.cid ?? null
        entry.error = error ?? membership?.note ?? null
        for (const r of membership?.imported ?? []) {
          entry.entries[r.cid] = { outcome: r.outcome, at: now().toISOString(), ...(r.memoryId && { memoryId: r.memoryId }), ...(r.inboxId && { inboxId: r.inboxId }), ...(r.error && { error: String(r.error).slice(0, 200) }) }
        }
      })
    }
    const imported = membership?.imported ?? []
    console.log(`📜 Canon ${canon}: ${fetched} documents fetched, version ${state.head?.seq ?? 'none'}${membership ? `, ${imported.length} records tried, ${membership.removed} left recall, ${membership.restored} came back` : ''}${error ? `, error: ${error}` : ''}`)
    return { canon, fetched, head: state.head?.cid ?? null, seq: state.head?.seq ?? null, ...(membership && { removed: membership.removed, restored: membership.restored, imported }), ...(error && { error }) }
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

  const summaryOf = (state, sub) => ({
    canon: state.canon,
    name: state.head?.name ?? state.versions[0]?.name ?? null,
    description: state.head?.description ?? null,
    seq: state.head?.seq ?? null,
    head: state.head?.cid ?? null,
    stewards: currentStewards(state),
    threshold: state.head?.threshold ?? state.versions[0]?.threshold ?? null,
    records: state.head?.records.length ?? 0,
    pending: state.versions.filter((v) => v.status === 'pending').length,
    openProposals: state.proposals.filter((p) => p.status === 'open').length,
    forks: state.forks,
    steward: Boolean(stewardKey(currentStewards(state))),
    subscription: sub ? { active: sub.active, mode: sub.mode, subscribedAt: sub.subscribedAt, unsubscribedAt: sub.unsubscribedAt, lastSync: sub.lastSync, error: sub.error } : null
  })

  const list = async () => {
    const subs = (await readSubs()).subscriptions
    const canons = new Set([...(await store.canons()), ...Object.keys(subs)])
    const out = []
    for (const canon of canons) {
      if (!(await store.has(canon))) continue
      out.push(summaryOf(resolveCanon(canon, await store.docsOf(canon)), subs[canon]))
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
      proposals: state.proposals.map((p) => ({ ...p, weights: weights.get(p.cid) ?? {} })),
      strayApprovals: state.strayApprovals,
      entries: sub ? Object.fromEntries(Object.entries(sub.entries)) : {},
      history: sub?.history ?? []
    }
  }

  // ---- peer routes ----

  const docsFor = async (canon) => (isRecordCid(canon) ? (await store.list({ canon })).map((e) => e.cid) : [])
  const docBytes = async (cid) => (isRecordCid(cid) ? (await store.get(cid))?.bytes ?? null : null)

  return { availability, createCanon, draftVersion, approveVersion, propose, importDoc, subscribe, unsubscribe, setMode, recallScopes, syncCanon, runOnce, list, view, docsFor, docBytes }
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
