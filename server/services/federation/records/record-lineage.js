// Lineage of a published record: from the records held for one root, work out the current version, the history,
// the notes and the withdrawal. Pure and synchronous: no files, no network, no store.
// Rules: docs/superpowers/specs/2026-12-11-published-memory-records-design.md
const MAX_PREV_STEPS = 10000

const byTimeThenCid = (a, b) => {
  if (a.record.createdAt !== b.record.createdAt) return a.record.createdAt < b.record.createdAt ? -1 : 1
  if (a.cid === b.cid) return 0
  return a.cid < b.cid ? -1 : 1
}

// Which of the lineage's own records (the author's patches and withdrawals of this root) each of them reaches by
// following prev links. Each record's prev chain is walked once, at most MAX_PREV_STEPS steps, and only as far as
// the first lineage record on it, whose own answer it then takes: the author's chain is walked about once in all,
// not once for every pair of records. A loop in the chain (only a lookup with cyclic data has one) ends a walk.
function prevReach(lineageItems, lookup) {
  const byCid = new Map(lineageItems.map((item) => [item.cid, item]))
  const below = new Map() // cid -> the first lineage record its prev chain reaches, or null
  const firstBelow = (item) => {
    if (below.has(item.cid)) return below.get(item.cid)
    const seen = new Set([item.cid])
    let current = item.record.prev
    for (let steps = 0; current && steps < MAX_PREV_STEPS && !seen.has(current); steps++) {
      if (byCid.has(current)) break
      seen.add(current)
      current = lookup(current)?.prev ?? null
    }
    const found = current && byCid.has(current) ? current : null
    below.set(item.cid, found)
    return found
  }
  // The lineage records `item` reaches, nearest first
  return (item) => {
    const reached = []
    const seen = new Set([item.cid])
    for (let cid = firstBelow(item); cid && !seen.has(cid); cid = firstBelow(byCid.get(cid))) {
      seen.add(cid)
      reached.push(cid)
    }
    return reached
  }
}

// The current one of the patches of one target: a patch that another of them reaches through prev was signed before
// it and drops out; of those left, the latest createdAt, then the larger CID. When every patch is reached (only a
// lookup with cyclic data can do that) all of them are compared by time. Any order of the patches gives the same one.
function currentOf(siblings, reach) {
  const cids = new Set(siblings.map((s) => s.cid))
  const reached = new Set()
  for (const sibling of siblings) {
    for (const cid of reach(sibling)) if (cid !== sibling.cid && cids.has(cid)) reached.add(cid)
  }
  const left = siblings.filter((s) => !reached.has(s.cid))
  return (left.length ? left : siblings).reduce((a, b) => (byTimeThenCid(a, b) < 0 ? b : a))
}

// Accepts patches in rounds until none more can be taken, so the order of the items never matters
function acceptPatches(rootItem, patches) {
  const accepted = new Map([[rootItem.cid, rootItem]])
  const taken = []
  let progress = true
  while (progress) {
    progress = false
    for (const item of patches) {
      if (accepted.has(item.cid) || !accepted.has(item.record.target)) continue
      accepted.set(item.cid, item)
      taken.push(item)
      progress = true
    }
  }
  return taken
}

function resolveLineage(rootCid, allItems, lookup) {
  const items = allItems.filter((item, i) => allItems.findIndex((o) => o.cid === item.cid) === i) // a CID listed twice counts once: the first wins
  const rootItem = items.find((i) => i.cid === rootCid && i.record.kind === 'publish')
  if (!rootItem) throw new Error('Root record not found')
  const author = rootItem.record.author
  const rejected = []
  const reject = (item, reason) => rejected.push({ cid: item.cid, reason })

  const patchCandidates = []
  const invalidates = []
  const annotateCandidates = []
  for (const item of items) {
    const { kind, root } = item.record
    if (item === rootItem) continue
    if (root !== rootCid || kind === 'publish') reject(item, 'not part of this lineage')
    else if (kind === 'annotate') annotateCandidates.push(item)
    else if (item.record.author !== author) reject(item, 'not by the author of the root')
    else if (kind === 'patch') patchCandidates.push(item)
    else invalidates.push(item)
  }

  const held = new Map(items.map((i) => [i.cid, i.record]))
  const find = (cid) => lookup(cid) ?? held.get(cid) ?? null
  const reach = prevReach([...patchCandidates, ...invalidates], find)

  // The withdrawal is the earliest invalidate of the root by its author. A patch is signed after the withdrawal, and
  // not taken, when it is dated later than that one or reaches any of the author's withdrawals of the root through
  // prev: each of them was signed before it in the author's chain.
  const rootWithdrawals = invalidates.filter((item) => item.record.target === rootCid).sort(byTimeThenCid)
  const withdrawal = rootWithdrawals[0]
  const withdrawalCids = new Set(rootWithdrawals.map((w) => w.cid))
  const afterWithdrawal = (item) => withdrawal
    && (item.record.createdAt > withdrawal.record.createdAt || reach(item).some((cid) => withdrawalCids.has(cid)))
  const livePatches = patchCandidates.filter((item) => {
    if (!afterWithdrawal(item)) return true
    reject(item, 'signed after the withdrawal')
    return false
  })

  const patches = acceptPatches(rootItem, livePatches)
  const acceptedPatchCids = new Set(patches.map((p) => p.cid))
  for (const item of livePatches) {
    if (!acceptedPatchCids.has(item.cid)) reject(item, 'targets a record outside this lineage')
  }

  const withdrawals = invalidates.filter((item) => {
    if (item.record.target === rootCid) return true
    reject(item, 'must target the root')
    return false
  }).sort(byTimeThenCid)

  const anchors = new Set([rootCid, ...acceptedPatchCids, ...withdrawals.map((w) => w.cid)])
  const annotations = annotateCandidates.filter((item) => {
    if (anchors.has(item.record.target)) return true
    reject(item, 'targets a record outside this lineage')
    return false
  }).sort(byTimeThenCid)

  const children = new Map()
  for (const patch of patches.sort(byTimeThenCid)) {
    const siblings = children.get(patch.record.target) ?? []
    siblings.push(patch)
    children.set(patch.record.target, siblings)
  }
  let head = rootItem
  while (children.has(head.cid)) head = currentOf(children.get(head.cid), reach)

  const versions = [rootItem, ...patches].sort((a, b) => (a === rootItem ? -1 : b === rootItem ? 1 : byTimeThenCid(a, b)))
    .map(({ cid, record }) => ({ cid, record, status: cid === head.cid ? 'current' : 'superseded' }))
  const first = withdrawals[0]
  return {
    root: rootCid,
    author,
    versions,
    head: head.cid,
    withdrawn: first ? { cid: first.cid, note: first.record.note, createdAt: first.record.createdAt } : null,
    annotations: annotations.map(({ cid, record }) => ({ cid, record })),
    rejected: rejected.sort((a, b) => (a.cid < b.cid ? -1 : 1))
  }
}

module.exports = { resolveLineage }
