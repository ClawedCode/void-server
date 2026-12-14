// The state of a canon, worked out from the verified documents held for it and the version this server follows.
// Pure and synchronous: no files, no network, no store. Every server that holds the same documents and follows the
// same version resolves the same state, in any order (ADR 0028).
//
// - The genesis (seq 1) counts when at least `threshold` of its own stewards signed it (its author, or an approve).
// - A later version counts when at least `threshold` of the stewards of the version it follows signed it, and the
//   version it follows counts with seq one less. So stewards, threshold and records change only with the consent of
//   the stewards before the change: early stewardship is one steward and threshold 1; community control is more
//   stewards and a higher threshold, handed over by the same rule.
// - Counted versions form a tree. Two counted versions after the same one is a fork: evidence that steward keys
//   were misused (a retired steward's key can always sign a branch off the versions it once kept), so a fork is
//   never resolved silently. No objective rule could do it: signer counts, lengths and dates are all choices an old
//   key can make.
// - The followed head (`pin`, the last version this server accepted) only ever advances to its descendants, one
//   counted version at a time. The pin and the versions before it are taken as counted (the owner accepted them, and
//   their approvals may have been pruned); only the versions after it are checked by signature.
// - Only forks on the way forward from the pin count: two counted versions after the pin or after one of its
//   descendants, and, while the pin is one this server moved to on its own rather than one the owner chose, a
//   counted sibling of the pin (a late branch is never settled by arrival order). While there is one, the head stays
//   at the pin and the state is `forked`, with every branch, until the owner follows one (which moves the pin and
//   the checkpoint). A fork before that is history: ignored for the head.
// - Without a pin, `head` is null and `proposedHead` is what the owner is asked to confirm: from the genesis, the
//   counted version with more signatures, then the larger CID. createdAt is shown, never used to order anything.
// - A version that follows the head but lacks signatures is pending; one that follows an earlier version on the
//   followed line is stale; one whose version before is not counted (or missing) is orphaned. A counted version
//   off the followed line is on a branch, and one ahead of the head while forked is held.
// - A proposal is accepted once a version on the followed line lists it in `accepts`; until then it is open.

const byCid = (a, b) => (a.cid === b.cid ? 0 : a.cid < b.cid ? -1 : 1)

// The counted tree of a canon from documents (or log entries shaped like them: { cid, doc: { kind, canon, author,
// seq, prev, target, stewards, threshold } }), as seen from `pin`. `checkpoint` is the version the owner chose: while
// the pin is one this server moved to on its own (pin !== checkpoint), a counted sibling of the pin is a fork too,
// so a late branch is never settled by the order documents arrived in. Also the versions a new version or approval
// may follow here (`allowedParents`): every counted version without a pin; with one, the pin, its counted
// descendants, and the pin's predecessor while the pin was not chosen.
function countCanon(canonCid, items, { pin = null, checkpoint = pin } = {}) {
  const genesis = items.find((d) => d.cid === canonCid && d.doc.kind === 'version' && d.doc.seq === 1)
  if (!genesis) return null
  const mine = items.filter((d) => d.cid !== canonCid && d.doc.canon === canonCid)
  const versions = [genesis, ...mine.filter((d) => d.doc.kind === 'version')].sort((a, b) => a.doc.seq - b.doc.seq || byCid(a, b))
  const byCidMap = new Map(versions.map((v) => [v.cid, v]))
  const byPrev = new Map()
  for (const v of versions) if (v.doc.prev) byPrev.set(v.doc.prev, [...(byPrev.get(v.doc.prev) ?? []), v])

  // Who signed each version: its author and the authors of approvals of it
  const signers = new Map()
  const addSigner = (version, key) => {
    if (!signers.has(version)) signers.set(version, new Set())
    signers.get(version).add(key)
  }
  for (const v of versions) addSigner(v.cid, v.doc.author)
  for (const a of mine.filter((d) => d.doc.kind === 'approve')) addSigner(a.doc.target, a.doc.author)
  const signedBy = (version, stewards) => [...(signers.get(version.cid) ?? [])].filter((k) => stewards.includes(k)).sort()

  // The pin and every held version before it: accepted by the owner, so counted whatever approvals are still held
  const accepted = new Set()
  const pinDoc = pin ? byCidMap.get(pin) ?? null : null
  for (let v = pinDoc; v; v = v.doc.prev ? byCidMap.get(v.doc.prev) : null) accepted.add(v.cid)

  // The tree of counted versions, from the genesis down (and from the pin, should a version before it be missing)
  const counted = new Map() // cid -> signers that count
  const children = new Map() // parent cid -> counted child versions
  const grow = (root) => {
    const queue = [root]
    while (queue.length) {
      const parent = queue.shift()
      const next = (byPrev.get(parent.cid) ?? []).filter((v) => v.doc.seq === parent.doc.seq + 1)
      const kids = []
      for (const v of next) {
        const signed = signedBy(v, parent.doc.stewards)
        if (signed.length < parent.doc.threshold && !accepted.has(v.cid)) continue
        counted.set(v.cid, signed)
        kids.push(v)
        queue.push(v)
      }
      children.set(parent.cid, kids)
    }
  }
  const genesisSigned = signedBy(genesis, genesis.doc.stewards)
  if (genesisSigned.length >= genesis.doc.threshold || accepted.has(genesis.cid)) {
    counted.set(genesis.cid, genesisSigned)
    grow(genesis)
  }
  if (pinDoc && !counted.has(pinDoc.cid)) {
    counted.set(pinDoc.cid, signedBy(pinDoc, pinDoc.doc.stewards))
    grow(pinDoc)
  }
  const kidsOf = (cid) => children.get(cid) ?? []

  // The pin and its counted descendants: the way forward, where a fork stops the head
  const forward = new Set()
  if (pinDoc) for (const queue = [pinDoc]; queue.length;) for (const v of [queue.shift()]) {
    forward.add(v.cid)
    queue.push(...kidsOf(v.cid))
  }
  const predecessor = pinDoc && checkpoint !== pin ? pinDoc.doc.prev : null
  const forkPoints = versions.filter((v) => kidsOf(v.cid).length > 1 && (!pinDoc || forward.has(v.cid) || v.cid === predecessor))
  const allowedParents = pinDoc ? new Set([...forward, ...(predecessor && counted.has(predecessor) ? [predecessor] : [])]) : new Set(counted.keys())
  return { genesis, mine, versions, byCidMap, signedBy, counted, kidsOf, pinDoc, forkPoints, allowedParents }
}

function resolveCanon(canonCid, allDocs, { pin = null, checkpoint = pin } = {}) {
  const docs = allDocs.filter((d, i) => allDocs.findIndex((o) => o.cid === d.cid) === i)
  const tree = countCanon(canonCid, docs, { pin, checkpoint })
  if (!tree) throw new Error('Canon genesis not found')
  const { genesis, mine, versions, byCidMap, signedBy, counted, kidsOf, pinDoc, forkPoints } = tree
  // From a version, the counted line the deterministic rule picks: more signatures, then the larger CID
  const proposedFrom = (start) => {
    let at = start
    for (let kids = kidsOf(at.cid); kids.length; kids = kidsOf(at.cid)) {
      at = [...kids].sort((x, y) => counted.get(y.cid).length - counted.get(x.cid).length || -byCid(x, y))[0]
    }
    return at
  }
  const forked = forkPoints.length > 0
  const proposed = counted.has(genesis.cid) ? proposedFrom(genesis) : null

  // The followed head: the pin, advanced along its only counted descendants while there is no fork ahead
  const pinned = pinDoc
  let head = pinned
  if (head && !forked) for (let kids = kidsOf(head.cid); kids.length === 1; kids = kidsOf(head.cid)) head = kids[0]

  // The followed line: the head and every version before it
  const line = new Set()
  for (let v = head; v; v = v.doc.prev ? byCidMap.get(v.doc.prev) : null) line.add(v.cid)
  const ancestorOf = (cid, of) => {
    for (let v = byCidMap.get(of); v; v = v.doc.prev ? byCidMap.get(v.doc.prev) : null) if (v.cid === cid) return true
    return false
  }

  const statusOf = (v) => {
    if (counted.has(v.cid)) {
      if (!head) return 'counted'
      if (v === head) return 'current'
      if (line.has(v.cid)) return 'superseded'
      return ancestorOf(head.cid, v.cid) ? 'held' : 'branch'
    }
    const parent = v.doc.prev ? byCidMap.get(v.doc.prev) : null
    if (v === genesis) return 'pending'
    if (!parent || !counted.has(parent.cid) || v.doc.seq !== parent.doc.seq + 1) return 'orphaned'
    if (head ? parent === head : !kidsOf(parent.cid).length) return 'pending'
    return line.has(parent.cid) || !head ? 'stale' : 'orphaned'
  }
  const stewardsBefore = (v) => (v === genesis ? genesis.doc.stewards : byCidMap.get(v.doc.prev)?.doc.stewards ?? [])
  const thresholdBefore = (v) => (v === genesis ? genesis.doc.threshold : byCidMap.get(v.doc.prev)?.doc.threshold ?? null)
  const versionOf = (v) => ({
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
    counted: counted.has(v.cid),
    status: statusOf(v),
    signers: counted.get(v.cid) ?? signedBy(v, stewardsBefore(v)),
    needed: thresholdBefore(v)
  })

  // Each fork: the version it splits after and every branch, with the version the branch leads to
  const forks = forkPoints.map((at) => ({
    at: at.cid,
    seq: at.doc.seq,
    branches: kidsOf(at.cid).map((first) => {
      const tip = proposedFrom(first)
      return {
        cid: first.cid,
        author: first.doc.author,
        createdAt: first.doc.createdAt,
        signers: counted.get(first.cid),
        followed: line.has(first.cid),
        tip: { cid: tip.cid, seq: tip.doc.seq, name: tip.doc.name, records: tip.doc.records.length, stewards: tip.doc.stewards, threshold: tip.doc.threshold, createdAt: tip.doc.createdAt }
      }
    })
  }))

  const acceptedBy = new Map()
  for (const v of versions.filter((x) => line.has(x.cid))) for (const p of v.doc.accepts) if (!acceptedBy.has(p)) acceptedBy.set(p, v.cid)
  const seqOf = (cid) => byCidMap.get(cid)?.doc.seq ?? 0
  const proposals = mine
    .filter((d) => d.doc.kind === 'propose')
    .sort((x, y) => seqOf(x.doc.target) - seqOf(y.doc.target) || byCid(x, y))
    .map(({ cid, doc }) => ({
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

  return {
    canon: canonCid,
    pin: pinned ? pinned.cid : null,
    pinMissing: Boolean(pin) && !byCidMap.has(pin),
    head: head ? versionOf(head) : null,
    proposedHead: proposed ? versionOf(proposed) : null,
    forked,
    forks,
    versions: versions.map(versionOf),
    proposals
  }
}

module.exports = { resolveCanon, countCanon }
