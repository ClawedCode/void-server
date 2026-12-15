// The state of a canon, worked out from the verified documents held for it and the version this server follows.
// Pure and synchronous: no files, no network, no store. Every server that holds the same documents and follows the
// same version resolves the same state, in any order (ADR 0028).
//
// - The genesis (seq 1) counts when at least `threshold` of its own stewards signed it (its author, or an approve).
// - A later version counts when at least `threshold` of the stewards of the version it follows signed it, and the
//   version it follows counts with seq one less. So stewards, threshold and records change only with the consent of
//   the stewards before the change: early stewardship is one steward and threshold 1; community control is more
//   stewards and a higher threshold, handed over by the same rule. An approval by a version's own author adds nothing.
// - The followed line starts at the version the owner chose (`checkpoint`; before any choice, the genesis) and runs
//   through the versions this server accepted since (to `pin`, its last accepted version), which count whatever
//   approvals are still held. From its end it extends one counted version at a time, while that version is the only
//   counted one after the end and no version on the line has two counted versions after it.
// - Two counted versions after the same version on the line is a fork: evidence that steward keys were misused (a
//   retired steward's key can always sign a branch off the versions it once kept), so a fork is never resolved
//   silently. No objective rule could do it: signer counts, lengths and dates are all choices an old key can make.
//   A fork anywhere from the checkpoint on (a late counted sibling of a version this server moved to on its own
//   included) holds the head where it is until the owner follows a branch, which moves the checkpoint. A fork before
//   the checkpoint is history, except the forks the owner chose a branch at (`chosen`), which stay in view so the
//   owner can switch to another branch (`earlierForks`).
// - Without a pin, `head` is null and `proposedHead` is the end of the line from the genesis: the last version
//   before the first fork, or the last counted one. At a fork the owner chooses a branch, and the line goes on along
//   it. createdAt is shown, never used to order anything.
// - A version that follows the end of the line but lacks signatures is pending; one that follows an earlier version
//   on the line is stale; one whose version before is not counted (or missing) is orphaned. A counted version off
//   the line is on a branch, or held while it follows the head of a canon held by a fork.
// - A proposal is accepted once a version on the followed line (or before it) lists it in `accepts`; until then it
//   is open.

const byCid = (a, b) => (a.cid === b.cid ? 0 : a.cid < b.cid ? -1 : 1)

// The counted tree and followed line of a canon from documents (or log entries shaped like them: { cid, doc: {
// kind, canon, author, seq, prev, target, stewards, threshold } }), as seen from `pin` and `checkpoint`. Also every
// held version after each version (`childrenOf`, in the order given), for the admission and pruning rules.
function countCanon(canonCid, items, { pin = null, checkpoint = pin } = {}) {
  const genesis = items.find((d) => d.cid === canonCid && d.doc.kind === 'version' && d.doc.seq === 1)
  if (!genesis) return null
  const mine = items.filter((d) => d.cid !== canonCid && d.doc.canon === canonCid)
  const held = [genesis, ...mine.filter((d) => d.doc.kind === 'version')]
  const versions = [...held].sort((a, b) => a.doc.seq - b.doc.seq || byCid(a, b))
  const byCidMap = new Map(versions.map((v) => [v.cid, v]))
  // Every held version after each one (seq one more), in the order given
  const byPrev = new Map()
  for (const v of held) {
    const parent = v.doc.prev ? byCidMap.get(v.doc.prev) : null
    if (parent && v.doc.seq === parent.doc.seq + 1) byPrev.set(parent.cid, [...(byPrev.get(parent.cid) ?? []), v])
  }
  const childrenOf = (cid) => byPrev.get(cid) ?? []

  // Who signed each version: its author and the authors of approvals of it
  const signers = new Map()
  const addSigner = (version, key) => {
    if (!signers.has(version)) signers.set(version, new Set())
    signers.get(version).add(key)
  }
  for (const v of versions) addSigner(v.cid, v.doc.author)
  for (const a of mine.filter((d) => d.doc.kind === 'approve')) addSigner(a.doc.target, a.doc.author)
  const signedBy = (version, stewards) => [...(signers.get(version.cid) ?? [])].filter((k) => stewards.includes(k)).sort()

  // The accepted line: from the checkpoint to the pin, counted whatever approvals are still held
  const pinDoc = pin ? byCidMap.get(pin) ?? null : null
  const accepted = []
  for (let v = pinDoc; v; v = v.doc.prev ? byCidMap.get(v.doc.prev) : null) {
    accepted.unshift(v)
    if (v.cid === checkpoint) break
  }
  const acceptedSet = new Set(accepted.map((v) => v.cid))

  // The tree of counted versions, from the genesis down (and from the start of the accepted line, should a version
  // before it have been pruned)
  const counted = new Map() // cid -> signers that count
  const kids = new Map() // parent cid -> counted child versions
  const grow = (root) => {
    for (const queue = [root]; queue.length;) {
      const parent = queue.shift()
      const next = []
      for (const v of childrenOf(parent.cid)) {
        const signed = signedBy(v, parent.doc.stewards)
        if (signed.length < parent.doc.threshold && !acceptedSet.has(v.cid)) continue
        counted.set(v.cid, signed)
        next.push(v)
        queue.push(v)
      }
      kids.set(parent.cid, next)
    }
  }
  const genesisSigned = signedBy(genesis, genesis.doc.stewards)
  if (genesisSigned.length >= genesis.doc.threshold || acceptedSet.has(genesis.cid)) {
    counted.set(genesis.cid, genesisSigned)
    grow(genesis)
  }
  if (accepted.length && !counted.has(accepted[0].cid)) {
    counted.set(accepted[0].cid, signedBy(accepted[0], accepted[0].doc.stewards))
    grow(accepted[0])
  }
  const kidsOf = (cid) => kids.get(cid) ?? []
  // The held versions after `v` that its stewards signed enough to count (whether or not `v` itself counts here)
  const countedAfter = (v) => childrenOf(v.cid).filter((k) => acceptedSet.has(k.cid) || signedBy(k, v.doc.stewards).length >= v.doc.threshold)

  // The followed line, extended from its end while nothing on it forks
  const line = pinDoc ? [...accepted] : counted.has(genesis.cid) ? [genesis] : []
  const forksAt = (v) => kidsOf(v.cid).length > 1
  let forked = line.some(forksAt)
  for (let next = line.length ? kidsOf(line[line.length - 1].cid) : []; !forked && next.length === 1; next = kidsOf(next[0].cid)) {
    line.push(next[0])
    forked = forksAt(next[0])
  }
  const lineSet = new Set(line.map((v) => v.cid))
  const tip = line[line.length - 1] ?? null
  // The versions before the line (held ones: the genesis at least)
  const before = new Set()
  for (let v = line[0]?.doc.prev ? byCidMap.get(line[0].doc.prev) : null; v; v = v.doc.prev ? byCidMap.get(v.doc.prev) : null) before.add(v.cid)
  if (line.length && line[0] !== genesis) before.add(genesis.cid)
  return { genesis, mine, versions, byCidMap, signedBy, counted, kidsOf, childrenOf, countedAfter, pinDoc, line, lineSet, tip, before, forked, forkPoints: line.filter(forksAt) }
}

// `chosen`: the forks the owner chose a branch at, [{ at, branch }] (the version before the fork, the branch chosen)
function resolveCanon(canonCid, allDocs, { pin = null, checkpoint = pin, chosen = [] } = {}) {
  const docs = allDocs.filter((d, i) => allDocs.findIndex((o) => o.cid === d.cid) === i)
  const tree = countCanon(canonCid, docs, { pin, checkpoint })
  if (!tree) throw new Error('Canon genesis not found')
  const { genesis, mine, versions, byCidMap, signedBy, counted, kidsOf, countedAfter, pinDoc, lineSet, tip, before, forked, forkPoints } = tree
  const head = pinDoc ? tip : null

  const statusOf = (v) => {
    const parent = v.doc.prev ? byCidMap.get(v.doc.prev) : null
    if (counted.has(v.cid)) {
      if (!head) return 'counted'
      if (v === head) return 'current'
      if (lineSet.has(v.cid) || before.has(v.cid)) return 'superseded'
      return parent === head ? 'held' : 'branch'
    }
    if (v === genesis) return 'pending'
    if (!parent || !counted.has(parent.cid) || v.doc.seq !== parent.doc.seq + 1) return 'orphaned'
    if (parent === tip) return 'pending'
    return lineSet.has(parent.cid) ? 'stale' : 'orphaned'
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

  // Each fork: the version it splits after and every branch. Nothing after a branch's first version is kept unless
  // it is the followed line, whose end is the branch's tip.
  const branchOf = (first, followed) => {
    const end = followed && lineSet.has(first.cid) ? tip : first
    return {
      cid: first.cid,
      author: first.doc.author,
      createdAt: first.doc.createdAt,
      signers: counted.get(first.cid) ?? signedBy(first, byCidMap.get(first.doc.prev)?.doc.stewards ?? []),
      followed,
      tip: { cid: end.cid, seq: end.doc.seq, name: end.doc.name, records: end.doc.records.length, stewards: end.doc.stewards, threshold: end.doc.threshold, createdAt: end.doc.createdAt }
    }
  }
  const forks = forkPoints.map((at) => ({ at: at.cid, seq: at.doc.seq, branches: kidsOf(at.cid).map((first) => branchOf(first, lineSet.has(first.cid))) }))
  // The forks before the line the owner chose a branch at, each with the branch chosen (the latest choice)
  const choices = new Map(chosen.map((c) => [c.at, c.branch]))
  const earlierForks = [...choices]
    .map(([at, branch]) => ({ at: byCidMap.get(at), branch }))
    .filter(({ at }) => at && !lineSet.has(at.cid))
    .map(({ at, branch }) => ({ at: at.cid, seq: at.doc.seq, branches: countedAfter(at).map((first) => branchOf(first, first.cid === branch)) }))
    .filter((fork) => fork.branches.length > 1)
    .sort((x, y) => x.seq - y.seq)

  const acceptedBy = new Map()
  for (const v of versions.filter((x) => lineSet.has(x.cid) || before.has(x.cid))) for (const p of v.doc.accepts) if (!acceptedBy.has(p)) acceptedBy.set(p, v.cid)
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
    pin: pinDoc ? pinDoc.cid : null,
    pinMissing: Boolean(pin) && !byCidMap.has(pin),
    head: head ? versionOf(head) : null,
    proposedHead: !head && tip ? versionOf(tip) : null,
    forked,
    forks,
    earlierForks,
    versions: versions.map(versionOf),
    proposals
  }
}

module.exports = { resolveCanon, countCanon }
