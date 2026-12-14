// The state of a canon, worked out from the verified documents held for it. Pure and synchronous: no files, no
// network, no store. Every server that holds the same documents resolves the same state, in any order (ADR 0028).
//
// - The genesis (seq 1) counts when at least `threshold` of its own stewards signed it (its author, or an approve).
// - A later version counts when at least `threshold` of the stewards of the version it follows signed it, and it
//   follows the version that counts at seq - 1. So stewards, threshold and records change only with the consent of
//   the stewards before the change: early stewardship is one steward and threshold 1; community control is more
//   stewards and a higher threshold, handed over by the same rule.
// - Two versions that both count after the same one (stewards signed two) is a fork: the one more of those stewards
//   signed wins, then the later createdAt, then the larger CID. The fork is reported, never hidden.
// - A version that follows the current one but lacks signatures is pending, with how many it has and needs; one that
//   follows an earlier version is stale (this server never approves it, though enough signatures would still count).
// - A proposal is accepted once a version that counts lists it in `accepts`; until then it is open.

const byTimeThenCid = (a, b) => {
  if (a.doc.createdAt !== b.doc.createdAt) return a.doc.createdAt < b.doc.createdAt ? -1 : 1
  return a.cid === b.cid ? 0 : a.cid < b.cid ? -1 : 1
}

function resolveCanon(canonCid, allDocs) {
  const docs = allDocs.filter((d, i) => allDocs.findIndex((o) => o.cid === d.cid) === i)
  const genesis = docs.find((d) => d.cid === canonCid && d.doc.kind === 'version' && d.doc.seq === 1)
  if (!genesis) throw new Error('Canon genesis not found')
  const mine = docs.filter((d) => d.cid !== canonCid && d.doc.canon === canonCid)

  // Who signed each version: its author and the authors of approvals of it
  const signers = new Map()
  const addSigner = (version, key) => {
    if (!signers.has(version)) signers.set(version, new Set())
    signers.get(version).add(key)
  }
  const versions = [genesis, ...mine.filter((d) => d.doc.kind === 'version')]
  for (const v of versions) addSigner(v.cid, v.doc.author)
  for (const a of mine.filter((d) => d.doc.kind === 'approve')) addSigner(a.doc.target, a.doc.author)
  const signedBy = (version, stewards) => [...(signers.get(version.cid) ?? [])].filter((k) => stewards.includes(k)).sort()

  const statuses = new Map() // version cid -> { status, signatures, needed, reason }
  const chain = []
  let head = null
  let forks = 0
  const genesisSigned = signedBy(genesis, genesis.doc.stewards)
  if (genesisSigned.length >= genesis.doc.threshold) {
    head = genesis
    chain.push(genesis)
    statuses.set(genesis.cid, { signers: genesisSigned, needed: genesis.doc.threshold })
    for (let guard = 0; guard < versions.length; guard++) {
      const parent = head
      const next = versions.filter((v) => v.doc.prev === parent.cid && v.doc.seq === parent.doc.seq + 1)
      const counted = next
        .map((v) => ({ v, signed: signedBy(v, parent.doc.stewards) }))
        .filter(({ signed }) => signed.length >= parent.doc.threshold)
      // Not signed enough: pending while it follows the current version, stale once another version came after
      for (const v of next) {
        if (!counted.some((c) => c.v === v)) {
          statuses.set(v.cid, { status: counted.length ? 'stale' : 'pending', signers: signedBy(v, parent.doc.stewards), needed: parent.doc.threshold })
        }
      }
      if (!counted.length) break
      counted.sort((a, b) => b.signed.length - a.signed.length || -byTimeThenCid(a.v, b.v))
      if (counted.length > 1) forks++
      for (const { v, signed } of counted.slice(1)) {
        statuses.set(v.cid, { status: 'fork-lost', signers: signed, needed: parent.doc.threshold })
      }
      head = counted[0].v
      statuses.set(head.cid, { signers: counted[0].signed, needed: parent.doc.threshold })
      chain.push(head)
    }
  } else {
    statuses.set(genesis.cid, { status: 'pending', signers: genesisSigned, needed: genesis.doc.threshold })
  }

  const onChain = new Set(chain.map((v) => v.cid))
  const versionOf = (v) => {
    const s = statuses.get(v.cid) ?? { status: 'orphaned', signers: [], needed: null }
    const status = onChain.has(v.cid) ? (v === head ? 'current' : 'superseded') : s.status ?? 'orphaned'
    return {
      cid: v.cid,
      seq: v.doc.seq,
      prev: v.doc.prev,
      author: v.doc.author,
      createdAt: v.doc.createdAt,
      name: v.doc.name,
      description: v.doc.description,
      stewards: v.doc.stewards,
      threshold: v.doc.threshold,
      records: v.doc.records,
      accepts: v.doc.accepts,
      note: v.doc.note,
      status,
      signers: s.signers,
      needed: s.needed
    }
  }

  const acceptedBy = new Map()
  for (const v of chain) for (const p of v.doc.accepts) if (!acceptedBy.has(p)) acceptedBy.set(p, v.cid)
  const proposals = mine.filter((d) => d.doc.kind === 'propose').sort(byTimeThenCid).map(({ cid, doc }) => ({
    cid,
    author: doc.author,
    createdAt: doc.createdAt,
    target: doc.target,
    add: doc.add,
    remove: doc.remove,
    note: doc.note,
    status: acceptedBy.has(cid) ? 'accepted' : 'open',
    acceptedIn: acceptedBy.get(cid) ?? null
  }))

  // Approvals of a version not held here: they count once the version arrives
  const known = new Set(versions.map((v) => v.cid))
  const strayApprovals = mine.filter((d) => d.doc.kind === 'approve' && !known.has(d.doc.target)).length

  return {
    canon: canonCid,
    head: head ? versionOf(head) : null,
    versions: versions.sort((a, b) => a.doc.seq - b.doc.seq || byTimeThenCid(a, b)).map(versionOf),
    forks,
    proposals,
    strayApprovals
  }
}

module.exports = { resolveCanon }
