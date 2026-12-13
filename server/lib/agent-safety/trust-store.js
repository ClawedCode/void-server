// Trust tiers keyed by a stable id (a platform user id, never a display name), persisted atomically:
//
//   { version: 1,
//     ids:    { [stableId]: { tier, setBy, note, updatedAt, history: { good, bad, streakStart, lastAt } } },
//     blocks: { [fingerprint]: { kind, note, createdAt } } }
//
// createTrustStore returns two objects so the split is structural, not a convention:
//   trust     for code that handles messages: read tiers, record interactions, ask for a suggestion, check
//             a message against the operator's blocks. It has no method that changes a tier.
//   operator  for the owner's own actions (a settings route, a CLI): setTier, blockText, unblockText, listBlocks.
// The ramp only ever suggests `known` for an `unknown` id after `minGood` good interactions in a row spanning
// `minDays`; a bad interaction restarts the streak. With autoPromote (off by default) that suggestion is
// applied as setBy 'auto-ramp'; nothing ever promotes to `trusted` or lifts `blocked` except the operator.
const { readJson, updateJson } = require('../atomic-json')
const { dataPath } = require('../../utils/data-dir')
const { fingerprint, FINGERPRINT_KINDS } = require('./fingerprint')

const TIERS = ['blocked', 'unknown', 'known', 'trusted']
const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/
const HASH = /^[0-9a-f]{16}$/
const MAX_NOTE = 200
const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_RAMP = { minGood: 5, minDays: 3 }

const isStableId = (id) => typeof id === 'string' && STABLE_ID.test(id)

const checkId = (id) => {
  if (!isStableId(id)) throw new TypeError('id must be 1-128 letters, digits or _ . : @ -, starting with a letter or digit')
}

const checkNote = (note) => {
  if (typeof note !== 'string' || note.length > MAX_NOTE) throw new TypeError(`note must be a string of at most ${MAX_NOTE} characters`)
}

const emptyState = () => ({ version: 1, ids: {}, blocks: {} })
const emptyHistory = () => ({ good: 0, bad: 0, streakStart: null, lastAt: null })
const freshRecord = () => ({ tier: 'unknown', setBy: null, note: '', updatedAt: null, history: emptyHistory() })

const normalizeState = (raw) => ({
  version: 1,
  ids: raw?.ids && typeof raw.ids === 'object' ? raw.ids : {},
  blocks: raw?.blocks && typeof raw.blocks === 'object' ? raw.blocks : {}
})

// 'known' when the record's good streak is long and old enough, else null.
const suggestionFor = (record, ramp, at) => {
  if (!record || record.tier !== 'unknown') return null
  const { good, streakStart } = record.history || {}
  if (!streakStart || good < ramp.minGood) return null
  return at - Date.parse(streakStart) >= ramp.minDays * DAY_MS ? 'known' : null
}

function createTrustStore ({ file = dataPath('agent-safety', 'trust.json'), now = () => new Date(), ramp = {}, autoPromote = false } = {}) {
  const rampOf = { ...DEFAULT_RAMP, ...ramp }
  const read = async () => normalizeState(await readJson(file, emptyState()))
  const mutate = (fn) => {
    let result
    return updateJson(file, emptyState(), (raw) => {
      const state = normalizeState(raw)
      result = fn(state)
      return state
    }, { mode: 0o600 }).then(() => result)
  }

  const get = async (id) => {
    checkId(id)
    return (await read()).ids[id] || null
  }

  const tierOf = async (id) => (await get(id))?.tier || 'unknown'

  const recordInteraction = async (id, { ok } = {}) => {
    checkId(id)
    if (typeof ok !== 'boolean') throw new TypeError('ok must be true or false')
    const at = now()
    return mutate((state) => {
      const record = state.ids[id] || freshRecord()
      const history = { ...emptyHistory(), ...record.history }
      if (ok) {
        history.good += 1
        history.streakStart = history.streakStart || at.toISOString()
      } else {
        history.bad += 1
        history.good = 0
        history.streakStart = null
      }
      history.lastAt = at.toISOString()
      const next = { ...record, history }
      if (autoPromote && suggestionFor(next, rampOf, at.getTime()) === 'known') {
        Object.assign(next, { tier: 'known', setBy: 'auto-ramp', updatedAt: at.toISOString() })
      }
      state.ids[id] = next
      return next
    })
  }

  const suggestTier = async (id) => suggestionFor(await get(id), rampOf, now().getTime())

  const list = async () => (await read()).ids

  const isBlocked = async (text) => {
    const { blocks } = await read()
    return FINGERPRINT_KINDS.some(kind => blocks[fingerprint(text, { kind })]?.kind === kind)
  }

  const setTier = async (id, tier, { note = '' } = {}) => {
    checkId(id)
    if (!TIERS.includes(tier)) throw new TypeError(`tier must be one of ${TIERS.join(', ')}`)
    checkNote(note)
    const updatedAt = now().toISOString()
    return mutate((state) => {
      const record = { ...(state.ids[id] || freshRecord()), tier, setBy: 'operator', note, updatedAt }
      state.ids[id] = record
      return record
    })
  }

  const blockText = async (text, { kind = 'exact', note = '' } = {}) => {
    checkNote(note)
    const hash = fingerprint(text, { kind })
    const createdAt = now().toISOString()
    return mutate((state) => {
      state.blocks[hash] = { kind, note, createdAt }
      return { hash, kind }
    })
  }

  const unblockText = async (hash) => {
    if (typeof hash !== 'string' || !HASH.test(hash)) throw new TypeError('hash must be 16 hex digits')
    return mutate((state) => {
      const existed = Boolean(state.blocks[hash])
      delete state.blocks[hash]
      return existed
    })
  }

  // The fingerprints only (the text was never stored), newest first.
  const listBlocks = async () => Object.entries((await read()).blocks)
    .map(([hash, b]) => ({ hash, kind: b?.kind ?? null, note: b?.note ?? '', createdAt: b?.createdAt ?? null }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))

  return {
    trust: { get, tierOf, recordInteraction, suggestTier, list, isBlocked },
    operator: { setTier, blockText, unblockText, listBlocks }
  }
}

module.exports = { createTrustStore, TIERS, isStableId }
