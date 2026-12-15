// Proposal weights: signals shown beside a canon proposal to help its stewards decide. Advisory only: a proposal
// is accepted by the stewards' threshold of signatures, never by a weight (ADR 0028).
//
// A weigher is { id, label, weigh(proposal, context) } resolving { value, detail } or null (no opinion). Weighers
// are pluggable: `support` ships here; a burn weigher is registered by whatever can verify token burns for a
// record (setBurnWeightSource), so the canon layer needs no chain itself.
const { toDecimalString } = require('../records/record-burn-format')

const weighers = new Map()

const registerProposalWeigher = (weigher) => {
  if (!weigher || typeof weigher.id !== 'string' || typeof weigher.weigh !== 'function') throw new Error('A proposal weigher needs an id and a weigh function')
  weighers.set(weigher.id, { label: weigher.id, ...weigher })
}
const unregisterProposalWeigher = (id) => weighers.delete(id)
const listProposalWeighers = () => [...weighers.values()].map(({ id, label }) => ({ id, label }))

// Each proposal's weights by weigher id. A weigher that fails or has no opinion is left out of that proposal.
const weighProposals = async (proposals, context = {}) => {
  const out = new Map()
  for (const proposal of proposals) {
    const weights = {}
    for (const { id, weigh } of weighers.values()) {
      const weight = await Promise.resolve().then(() => weigh(proposal, { ...context, proposals })).catch((err) => {
        console.log(`⚠️ Proposal weigher ${id} failed for ${proposal.cid}: ${err?.message}`)
        return null
      })
      if (weight && Number.isFinite(weight.value)) weights[id] = { value: weight.value, ...(weight.detail !== undefined && { detail: weight.detail }) }
    }
    out.set(proposal.cid, weights)
  }
  return out
}

// Support: how many distinct keys proposed the same change to at least one record (an add, or a removal) as this
// proposal. Verifiable offline from the signed proposals alone.
const supportWeigher = {
  id: 'support',
  label: 'Support',
  weigh: (proposal, { proposals }) => {
    const changes = new Set([...proposal.add.map((c) => `+${c}`), ...proposal.remove.map((c) => `-${c}`)])
    const keys = new Set()
    for (const other of proposals) {
      if ([...other.add.map((c) => `+${c}`), ...other.remove.map((c) => `-${c}`)].some((c) => changes.has(c))) keys.add(other.author)
    }
    return { value: keys.size, detail: { keys: keys.size } }
  }
}
registerProposalWeigher(supportWeigher)

// Burns: the verified token burns behind the records a proposal adds (ADR 0027). `source(recordCids)` resolves a
// Map of cid -> { verified, raw, decimals, txs, network } from what is already verified (the record burn ledger: no
// chain read per view), asked once per weighing for every record the proposals add; null turns the weigher off.
// Raw amounts are summed as integers, so the detail's `amount` is the exact decimal text; `value` is that amount as
// a number, for ordering only. The detail also says how many transactions, how many of the added records have a
// burn and on which network they were verified (absent when none is). Advisory like every weight: nothing here decides.
const RAW = /^\d{1,40}$/ // a raw token amount: an integer, as the ledger writes it
const setBurnWeightSource = (source) => {
  if (!source) return unregisterProposalWeigher('burn')
  const batches = new WeakMap() // the proposals being weighed -> their burns
  registerProposalWeigher({
    id: 'burn',
    label: 'Burned',
    weigh: async (proposal, { proposals = [proposal] }) => {
      if (!batches.has(proposals)) batches.set(proposals, source([...new Set(proposals.flatMap((p) => p.add))]))
      const burns = await batches.get(proposals)
      let raw = 0n
      let decimals = 0
      let txs = 0
      let records = 0
      let network = null
      for (const cid of proposal.add) {
        const burn = burns.get(cid)
        if (!burn?.verified || !RAW.test(burn.raw ?? '') || !Number.isInteger(burn.decimals)) continue
        network ||= typeof burn.network === 'string' ? burn.network : null
        decimals = burn.decimals // one mint per ledger, so one scale
        raw += BigInt(burn.raw)
        txs += Array.isArray(burn.txs) ? burn.txs.length : 0
        records++
      }
      const amount = toDecimalString(raw, decimals)
      return { value: Number(amount), detail: { amount, txs, records, ...(network && { network }) } }
    }
  })
}
module.exports = { registerProposalWeigher, unregisterProposalWeigher, listProposalWeighers, weighProposals, setBurnWeightSource }
