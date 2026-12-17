// Record burns (ADR 0027): burning $CLAWED for a published record, and finding and verifying the burns of the records
// this server holds. A burn is an SPL token burn whose memo names the record's CID, signed by the wallet that burned;
// the transaction on chain is the proof, so nothing here trusts a peer or the owner's word about one
// (record-burn-format). The record's author's burns are its weight; burns by any other wallet are endorsements
// (ADR 0036), counted apart and never instead of the author's.
//
// - Burning is real money. It is off until the owner turns it on, and every burn takes two calls: a quote that reads
//   the wallet's network, the mint and the balance and names the exact amount, mint, wallet and network, then the
//   burn itself, which must repeat those four values and spend the quote (single use, 2 minutes).
// - Verification is read-only: transaction signatures (hints) come from this server's own burns (for its own records,
//   and backing other authors' records), from the owner, and from the chain itself (the signatures of the wallet of an
//   author of held records whose memo names any held record); each is checked
//   against the finalized transaction through the token gate's RPC (time limits, no retries). A burn counts only on
//   the configured network and mint.
// - The ledger is data/federation/records/burns.jsonl, appended only: `hint`, `signed`, then one final `verified`,
//   `rejected`, `failed` or `lapsed` per (record, transaction). Settings and the chain scan's place per author live in
//   data/federation/record-burns.json.
// - getBurnWeight(cid) answers { verified, amount, txs, ..., endorsements } from the ledger alone, with no RPC:
//   governance and the mirror's ranking read it. Canon weights read the author's burn only.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { HttpError } = require('../../../lib/http-error')
const { readJson, updateJson } = require('../../../lib/atomic-json')
const { createTtlCache } = require('../../../lib/ttl-cache')
const { dataPath } = require('../../../utils/data-dir')
const { cidDigest, isRecordCid } = require('./record-format')
const { CLAWED_TOKEN } = require('../token-gate-service')
const { NETWORK_NAMES, networkOfGenesis, burnMemo, memoCids, isSignature, toRaw, toWhole, burnOfTransaction } = require('./record-burn-format')

const KINDS = ['publish', 'patch', 'invalidate', 'annotate']
// Network parameters (ADR 0027): whole tokens a record of each kind needs to count as burned, and what a burn offers
// by default. Fixed token amounts, deliberately small, not following the token's price (ADR 0027, Amounts).
const DEFAULTS = Object.freeze({
  burning: false,
  verify: true,
  network: 'mainnet-beta',
  mint: CLAWED_TOKEN.mint,
  decimals: CLAWED_TOKEN.decimals,
  amounts: Object.freeze({ publish: '1000', patch: '250', invalidate: '250', annotate: '100' })
})
const MAX_BURN = 100000000n // whole tokens in one burn: a guard against a slip of the keyboard, not a network rule
const QUOTE_TTL_MS = 2 * 60 * 1000
const RPC_TIMEOUT_MS = 15000 // a wallet RPC read for a quote
const GENESIS_TTL_MS = 60 * 60 * 1000
const GENESIS_FAILURE_TTL_MS = 10000
const LAPSE_MS = 24 * 60 * 60 * 1000 // a transaction still not found this long after it was first named never landed
// Proofs of one record still waiting for a check. Only unchecked proofs count: a rejected one is settled, so junk
// transactions that name a record cannot crowd out its real burn
const MAX_PENDING_PER_RECORD = 32
const SIGNATURE_PAGE = 1000
const MAX_SIGNATURE_PAGES = 3 // signature pages one chain scan of an author reads; the next scan resumes where it stopped
const MAX_FETCHES_PER_SCAN = 25 // transactions one chain scan of an author fetches; the next scan resumes where it stopped
const DISCOVER_EVERY_MS = 6 * 60 * 60 * 1000
const DISCOVER_AUTHORS_PER_RUN = 20
const SCAN_AGAIN_MS = 10 * 60 * 1000
const VERIFY_PER_RUN = 50
const VERIFY_CONCURRENCY = 2
const FINAL = new Set(['verified', 'rejected', 'failed', 'lapsed'])
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const AMOUNT = /^\d{1,12}(\.\d{1,12})?$/
const JOB_ID = 'federation-record-burns'
const JOB_EVERY_MS = 30 * 60 * 1000

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const amountText = (value) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : value)
const fractionDigits = (text) => (text.split('.')[1] ?? '').length
const BURNING_OFF = 'Burning is off. Turn it on under Federation › Records › Record burns first.'

const settingProblem = (key, value) => {
  if (key === 'burning' || key === 'verify') return typeof value === 'boolean' ? null : `${key} must be true or false`
  if (key === 'network') return NETWORK_NAMES.includes(value) ? null : `network must be one of ${NETWORK_NAMES.join(', ')}`
  if (key === 'mint') return typeof value === 'string' && BASE58_KEY.test(value) ? null : 'mint must be a base58 address'
  if (key === 'decimals') return Number.isInteger(value) && value >= 0 && value <= 12 ? null : 'decimals must be an integer from 0 to 12'
  if (key === 'amounts') {
    if (!isPlainObject(value)) return 'amounts must be an object'
    for (const [kind, amount] of Object.entries(value)) {
      if (!KINDS.includes(kind)) return `Unknown record kind in amounts: ${kind}`
      const text = amountText(amount)
      if (typeof text !== 'string' || !AMOUNT.test(text) || !(Number(text) > 0)) return `amounts.${kind} must be a number above 0`
    }
    return null
  }
  return `Unknown setting: ${key}`
}

const normalizeSettings = (raw) => {
  const stored = isPlainObject(raw) ? raw : {}
  const settings = {}
  for (const [key, value] of Object.entries(DEFAULTS)) settings[key] = settingProblem(key, stored[key]) ? value : stored[key]
  settings.amounts = { ...DEFAULTS.amounts }
  if (isPlainObject(stored.amounts)) {
    for (const kind of KINDS) {
      const text = amountText(stored.amounts[kind])
      if (!settingProblem('amounts', { [kind]: text }) && fractionDigits(text) <= settings.decimals) settings.amounts[kind] = text
    }
  }
  return settings
}

const normalizeState = (raw) => {
  const state = isPlainObject(raw) ? raw : {}
  const scans = Object.create(null)
  if (isPlainObject(state.scans)) {
    for (const [author, scan] of Object.entries(state.scans)) {
      if (!BASE58_KEY.test(author) || !isPlainObject(scan)) continue
      const signature = (v) => (isSignature(v) ? v : null)
      scans[author] = { until: signature(scan.until), before: signature(scan.before), top: signature(scan.top), at: typeof scan.at === 'string' ? scan.at : null }
    }
  }
  return { settings: normalizeSettings(state.settings), scans }
}

const explorerUrl = (tx, network) => {
  if (network === 'mainnet-beta') return `https://solscan.io/tx/${tx}`
  if (network === 'devnet' || network === 'testnet') return `https://solscan.io/tx/${tx}?cluster=${network}`
  return null
}

const withTimeout = (promise, ms, message) => {
  let timer
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(message), { code: 'TIMEOUT' })), ms) })
  ]).finally(() => clearTimeout(timer))
}

/**
 * @param {object} deps
 * @param {object} deps.store the record store (entryByDigest, list)
 * @param {object} deps.rpc the read-only Solana RPC: getGenesisHash(), getParsedTransaction(sig, opts), getSignaturesForAddress(address, opts, commitment)
 * @param {object} deps.wallet holds(address), addresses() -> [{ publicKey, label }], available() -> reason or null, burnContext({ owner, mint }), burnWithMemo({...})
 */
function createRecordBurns({ store, rpc, wallet, dir = dataPath('federation', 'records'), file = dataPath('federation', 'record-burns.json'), now = () => new Date(), log = console.log }) {
  const ledgerFile = path.join(dir, 'burns.jsonl')
  const proofs = new Map() // `${cid} ${tx}` -> { cid, tx, state, firstAt, at, source?, wallet?, raw?, burner?, endorsement?, slot?, blockTime?, network?, mint?, error? }
  const byCid = new Map() // cid -> Set of keys
  const transient = new Map() // key -> the last reason a pending proof could not be checked (not written down)
  const quotes = createTtlCache({ maxSize: 100, now: () => now().getTime() })
  const genesis = createTtlCache({ now: () => now().getTime() })
  const inFlight = new Map() // key -> promise of a running verification
  let loading = null
  let needsNewline = false
  let queue = Promise.resolve() // ledger appends, in order
  let burning = Promise.resolve() // one burn at a time

  const readState = async () => normalizeState(await readJson(file, {}))
  const updateState = (fn) => updateJson(file, {}, async (raw) => {
    const state = normalizeState(raw)
    await fn(state)
    return state
  }, { mode: 0o600 })

  const keyOf = (cid, tx) => `${cid} ${tx}`
  const apply = (line) => {
    if (!isRecordCid(line?.cid) || !isSignature(line.tx) || typeof line.event !== 'string') return
    const key = keyOf(line.cid, line.tx)
    const current = proofs.get(key)
    if (current && FINAL.has(current.state)) return // a final event is never undone
    const at = typeof line.at === 'string' ? line.at : ''
    const base = current ?? { cid: line.cid, tx: line.tx, state: 'pending', firstAt: at }
    let next
    if (line.event === 'signed') {
      next = { ...base, source: 'own', amountRaw: line.amountRaw, wallet: line.wallet }
    } else if (line.event === 'hint') {
      next = { ...base, source: base.source ?? line.source }
    } else if (line.event === 'verified') {
      next = { ...base, state: 'verified', raw: line.raw, decimals: line.decimals, burner: line.burner, endorsement: line.endorsement === true, slot: line.slot ?? null, blockTime: line.blockTime ?? null, network: line.network, mint: line.mint }
    } else if (FINAL.has(line.event)) {
      next = { ...base, state: line.event, error: typeof line.reason === 'string' ? line.reason : null, network: line.network ?? null }
    } else return
    next.at = at
    proofs.set(key, next)
    if (!byCid.has(line.cid)) byCid.set(line.cid, new Set())
    byCid.get(line.cid).add(key)
    if (FINAL.has(next.state)) transient.delete(key)
  }

  const load = () => {
    loading ||= (async () => {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
      const text = await fs.promises.readFile(ledgerFile, 'utf8').catch((err) => {
        if (err.code === 'ENOENT') return ''
        throw err
      })
      needsNewline = text !== '' && !text.endsWith('\n')
      // From here on synchronous, so no reader sees a half-built index
      proofs.clear()
      byCid.clear()
      transient.clear()
      for (const line of text.split('\n')) {
        if (!line) continue
        let parsed = null
        try {
          parsed = JSON.parse(line)
        } catch {
          continue // a half-written line
        }
        apply(parsed)
      }
    })().catch((err) => {
      loading = null
      throw err
    })
    return loading
  }

  // Read the ledger again after something else (a snapshot restore) changed it: queued behind any append
  const reload = () => {
    const run = queue.then(() => {
      loading = null
      return load()
    })
    queue = run.catch(() => {})
    return run
  }

  const append = (line) => {
    const run = queue.then(async () => {
      const entry = { at: now().toISOString(), ...line }
      const prefix = needsNewline ? '\n' : ''
      needsNewline = true
      await fs.promises.appendFile(ledgerFile, `${prefix}${JSON.stringify(entry)}\n`, { mode: 0o600 })
      needsNewline = false
      apply(entry)
    })
    queue = run.catch(() => {})
    return run
  }

  // The store's log entry of a held record (kind, author), in any spelling of its CID; null when not held
  const heldRecord = async (cid) => {
    const digest = isRecordCid(cid) ? cidDigest(cid) : null
    const entry = digest ? await store.entryByDigest(digest) : null
    return entry && entry.cid === cid ? entry : null
  }
  const requireHeld = async (cid) => {
    if (!isRecordCid(cid)) throw new HttpError(400, 'Not a record CID')
    const entry = await heldRecord(cid)
    if (!entry) throw new HttpError(404, 'Record not found on this server')
    return entry
  }

  // The network the read-only RPC is on, or null when it cannot be read (kept briefly, so a refused RPC is not asked
  // again at once)
  const rpcNetwork = () => genesis.getOrSet('genesis', (v) => (v ? GENESIS_TTL_MS : GENESIS_FAILURE_TTL_MS), () => Promise.resolve()
    .then(() => rpc.getGenesisHash())
    .then(networkOfGenesis, (err) => {
      log(`⚠️ Solana RPC network could not be read (${err?.code || err?.name || 'error'})`)
      return null
    }))

  // Whether a verified proof counts: on the configured network and mint, and an endorsement at least the floor (the
  // note minimum: dust does not back a record)
  const onChain = (proof, settings) => proof.state === 'verified' && proof.network === settings.network && proof.mint === settings.mint
  const endorsementFloor = (settings) => toRaw(settings.amounts.annotate, settings.decimals)
  const counts = (proof, settings) => onChain(proof, settings) && (!proof.endorsement || BigInt(proof.raw) >= endorsementFloor(settings))

  // A proof the ledger holds, as the API shows it
  const proofView = (proof, settings) => ({
    tx: proof.tx,
    state: proof.state,
    source: proof.source ?? null,
    at: proof.at,
    ...(proof.state === 'verified' && {
      amount: toWhole(proof.raw, proof.decimals),
      // Exact: raw units as a string and the mint's decimals (amount is a convenience number)
      raw: proof.raw,
      decimals: proof.decimals,
      burner: proof.burner,
      endorsement: proof.endorsement,
      blockTime: proof.blockTime,
      network: proof.network,
      counts: counts(proof, settings)
    }),
    ...(proof.error && { error: proof.error }),
    ...(proof.state === 'pending' && transient.has(keyOf(proof.cid, proof.tx)) && { error: transient.get(keyOf(proof.cid, proof.tx)) }),
    explorerUrl: explorerUrl(proof.tx, proof.network ?? settings.network)
  })

  const weightOf = (cid, settings, kind) => {
    let raw = 0n
    const txs = []
    const pending = []
    const backing = { raw: 0n, wallets: new Set(), txs: [] }
    for (const key of byCid.get(cid) ?? []) {
      const proof = proofs.get(key)
      if (proof.state === 'pending') pending.push(proof.tx)
      if (!counts(proof, settings)) continue
      if (proof.endorsement) {
        backing.raw += BigInt(proof.raw)
        backing.wallets.add(proof.burner)
        backing.txs.push(proof.tx)
        continue
      }
      raw += BigInt(proof.raw)
      txs.push(proof.tx)
    }
    const minimum = kind ? Number(settings.amounts[kind]) : null
    const amount = toWhole(raw, settings.decimals)
    return {
      verified: raw > 0n,
      amount,
      raw: raw.toString(),
      decimals: settings.decimals,
      txs,
      pending,
      minimum,
      meetsMinimum: raw > 0n && minimum !== null && raw >= toRaw(settings.amounts[kind], settings.decimals),
      network: settings.network,
      // Burns by other wallets (ADR 0036): apart from the author's, each at least the note minimum. They order records
      // after the author's burn and never make a record meet its minimum.
      endorsements: { amount: toWhole(backing.raw, settings.decimals), raw: backing.raw.toString(), wallets: backing.wallets.size, txs: backing.txs }
    }
  }

  /**
   * The verified burn weight of a record, from the ledger alone (no RPC): { verified, amount (whole tokens), raw,
   * decimals (of the mint, so raw / 10^decimals is the exact amount), txs (verified transaction signatures), pending,
   * minimum, meetsMinimum, network, endorsements }. Everything but `endorsements` is the author's burn alone;
   * `endorsements` is { amount, raw, wallets (distinct burners), txs } of the burns by other wallets, each at least the
   * note minimum. Only burns on the configured network and mint count. A record this server does not hold has no
   * kind, so no minimum.
   */
  const getBurnWeight = async (cid) => {
    await load()
    const { settings } = await readState()
    return weightOf(cid, settings, (await heldRecord(cid))?.kind)
  }

  // Weights of many records in one pass: cid -> weight
  const weights = async (cids) => {
    await load()
    const { settings } = await readState()
    const result = new Map()
    for (const cid of cids) if (isRecordCid(cid)) result.set(cid, weightOf(cid, settings, (await heldRecord(cid))?.kind))
    return result
  }

  const pendingCount = (cid) => [...(byCid.get(cid) ?? [])].filter((key) => proofs.get(key).state === 'pending').length

  const hint = async (cid, tx, source) => {
    const key = keyOf(cid, tx)
    if (proofs.has(key)) return false
    if (pendingCount(cid) >= MAX_PENDING_PER_RECORD) return false
    await append({ event: 'hint', cid, tx, source })
    return true
  }

  // A finalized transaction checked for a burn of `entry` (record-burn-format): the verified ledger line, or the
  // reason. `burner` is the wallet expected to have burned when one is known (a chain scan's, this server's own).
  const verifiedLine = (cid, tx, parsed, entry, settings, network, burner = null) => {
    const result = burnOfTransaction(parsed, { cid, author: entry.author, burner, mint: settings.mint, decimals: settings.decimals })
    if (!result.ok) return { error: result.error }
    return {
      line: {
        event: 'verified', cid, tx, raw: result.raw.toString(), decimals: settings.decimals, burner: result.burner,
        ...(result.endorsement && { endorsement: true }),
        slot: result.slot, blockTime: result.blockTime, network, mint: settings.mint
      }
    }
  }
  const fetchFinalized = (tx) => Promise.resolve()
    .then(() => rpc.getParsedTransaction(tx, { commitment: 'finalized', maxSupportedTransactionVersion: 0 }))
    .then((parsed) => ({ parsed }), (err) => {
      // The code or name only: an RPC error message can carry the RPC URL and its API key
      log(`⚠️ Record burn check failed (${err?.code || err?.name || 'error'})`)
      return { err }
    })

  // Check one pending proof against the finalized transaction. Resolves the proof's state afterwards. A transaction
  // the RPC does not give (not finalized yet, or it never landed) stays pending; one still missing LAPSE_MS after it
  // was first named has lapsed. An RPC that cannot be read, or one on another network, leaves it pending.
  const verifyNow = async (cid, tx) => {
    const key = keyOf(cid, tx)
    const proof = proofs.get(key)
    if (!proof || proof.state !== 'pending') return proof?.state ?? null
    const { settings } = await readState()
    if (!settings.verify) {
      transient.set(key, 'Verification is off')
      return 'pending'
    }
    const entry = await heldRecord(cid)
    if (!entry) {
      transient.set(key, 'The record is not held on this server')
      return 'pending'
    }
    const network = await rpcNetwork()
    if (!network) {
      transient.set(key, 'The Solana RPC could not be read')
      return 'pending'
    }
    if (network !== settings.network) {
      transient.set(key, `The Solana RPC is on ${network}, but burns count on ${settings.network}`)
      return 'pending'
    }
    const fetched = await fetchFinalized(tx)
    if (fetched.err) {
      transient.set(key, 'The Solana RPC could not be read')
      return 'pending'
    }
    if (!fetched.parsed) {
      if (now().getTime() - Date.parse(proof.firstAt) > LAPSE_MS) {
        await append({ event: 'lapsed', cid, tx, reason: 'The transaction was never found on chain', network })
        return 'lapsed'
      }
      transient.set(key, 'Not finalized on chain yet')
      return 'pending'
    }
    const checked = verifiedLine(cid, tx, fetched.parsed, entry, settings, network, proof.wallet ?? null)
    if (checked.error) {
      await append({ event: 'rejected', cid, tx, reason: checked.error, network })
      return 'rejected'
    }
    await append(checked.line)
    log(`🔥 Record ${checked.line.endorsement ? 'endorsement' : 'burn'} verified: ${toWhole(checked.line.raw, settings.decimals)} for ${cid}`)
    return 'verified'
  }
  const verify = (cid, tx) => {
    const key = keyOf(cid, tx)
    if (!inFlight.has(key)) inFlight.set(key, verifyNow(cid, tx).finally(() => inFlight.delete(key)))
    return inFlight.get(key)
  }

  // Every pending proof, oldest first, at most `limit`, a few at a time
  const verifyPending = async ({ limit = VERIFY_PER_RUN } = {}) => {
    await load()
    const pending = [...proofs.values()].filter((p) => p.state === 'pending').sort((a, b) => (a.firstAt < b.firstAt ? -1 : 1)).slice(0, limit)
    const states = {}
    const next = async () => {
      for (let p = pending.shift(); p; p = pending.shift()) {
        const state = await verify(p.cid, p.tx)
        states[state] = (states[state] ?? 0) + 1
      }
    }
    await Promise.all(Array.from({ length: VERIFY_CONCURRENCY }, next))
    return states
  }

  /**
   * The owner names a transaction as a burn for a held record: it is checked at once. Resolves the proof.
   */
  const addProof = async (cid, tx) => {
    await load()
    await requireHeld(cid)
    if (!isSignature(tx)) throw new HttpError(400, 'A transaction signature is base58, 64 to 88 characters')
    const key = keyOf(cid, tx)
    if (!proofs.has(key) && pendingCount(cid) >= MAX_PENDING_PER_RECORD) throw new HttpError(409, `A record waits on at most ${MAX_PENDING_PER_RECORD} unchecked burn proofs; try again once they are checked`)
    await hint(cid, tx, 'owner')
    await verify(cid, tx)
    const { settings } = await readState()
    return proofView(proofs.get(key), settings)
  }

  /**
   * Read the chain for burns by `author`: the finalized signatures of the author's wallet, newest first, down to where
   * the last complete scan began. Each whose memo names a record this server holds is fetched and checked: a burn by
   * that wallet for its own record, or for another author's (an endorsement, ADR 0036). Only a burn that counts is
   * written down (as a `chain` hint and its `verified` line): the record author's burn, or an endorsement by that
   * wallet at least the floor. Transactions that merely name a record, and dust, leave no trace and cannot crowd out
   * a record's burn. One scan reads at most MAX_SIGNATURE_PAGES pages and
   * fetches at most MAX_FETCHES_PER_SCAN transactions; when it stops early (or the RPC fails) it keeps its place, and
   * the next scan resumes from there, so an older burn under many newer transactions is still reached. The scan's
   * starting point moves only once it has caught up. Resolves { found, scanned, caughtUp }.
   */
  const discover = async (author) => {
    if (typeof author !== 'string' || !BASE58_KEY.test(author)) throw new HttpError(400, 'An author is a base58 public key of 32 to 44 characters')
    await load()
    const { settings, scans } = await readState()
    if (!settings.verify) return { found: 0, scanned: 0, caughtUp: false, skipped: 'Verification is off' }
    const network = await rpcNetwork()
    if (!network) throw new HttpError(503, 'The Solana RPC could not be read; try again later')
    if (network !== settings.network) return { found: 0, scanned: 0, caughtUp: false, skipped: `The Solana RPC is on ${network}, but burns count on ${settings.network}` }

    const scan = scans[author] ?? {}
    const until = scan.until ?? undefined
    let before = scan.before ?? null // the oldest signature already handled in the pass under way (exclusive)
    let top = before ? scan.top : null // the newest signature of the pass under way: the next pass stops there
    let fetches = MAX_FETCHES_PER_SCAN
    let found = 0
    let scanned = 0
    let caughtUp = false
    let stopped = false

    // One signature of the wallet's list; false when the scan must stop before it (out of fetches, or the RPC failed).
    // Its transaction is fetched at most once, however many held records its memo field names, and checked against
    // each of them.
    const handle = async (entry) => {
      if (entry?.err || !isSignature(entry?.signature)) return true
      const tx = entry.signature
      const candidates = []
      for (const cid of memoCids(entry.memo)) {
        const known = proofs.get(keyOf(cid, tx))
        if (known && known.state !== 'pending') continue
        const held = await heldRecord(cid)
        if (held) candidates.push({ cid, held })
      }
      if (candidates.length === 0) return true
      if (fetches === 0) return false
      fetches--
      const fetched = await fetchFinalized(tx)
      if (fetched.err) return false
      if (!fetched.parsed) return true // finalized but not served (a pruned RPC): the owner can still name it
      for (const { cid, held } of candidates) {
        const known = proofs.get(keyOf(cid, tx))
        if (known && known.state !== 'pending') continue
        if (known) {
          // Named earlier (by the owner, or burned here): checked as verifyNow checks it, with its own wallet
          const checked = verifiedLine(cid, tx, fetched.parsed, held, settings, network, known.wallet ?? null)
          await append(checked.error ? { event: 'rejected', cid, tx, reason: checked.error, network } : checked.line)
          if (!checked.error) found++
          continue
        }
        const checked = verifiedLine(cid, tx, fetched.parsed, held, settings, network, author)
        // Only a burn that counts is written down: junk leaves no trace, and neither does an endorsement under the floor
        if (checked.error || !counts({ ...checked.line, state: 'verified' }, settings)) continue
        await append({ event: 'hint', cid, tx, source: 'chain' })
        await append(checked.line)
        log(`🔥 Record ${checked.line.endorsement ? 'endorsement' : 'burn'} found on chain: ${toWhole(checked.line.raw, settings.decimals)} for ${cid}`)
        found++
      }
      return true
    }

    for (let page = 0; page < MAX_SIGNATURE_PAGES && !stopped; page++) {
      const batch = await rpc.getSignaturesForAddress(author, { limit: SIGNATURE_PAGE, ...(until && { until }), ...(before && { before }) }, 'finalized')
      const list = Array.isArray(batch) ? batch : []
      top ||= list.find((s) => isSignature(s?.signature))?.signature ?? null
      for (const entry of list) {
        if (!(await handle(entry))) {
          stopped = true
          break
        }
        scanned++
        if (isSignature(entry?.signature)) before = entry.signature
      }
      if (!stopped && list.length < SIGNATURE_PAGE) caughtUp = true
      if (caughtUp) break
    }

    await updateState((s) => {
      s.scans[author] = caughtUp
        ? { until: top ?? s.scans[author]?.until ?? null, before: null, top: null, at: now().toISOString() }
        : { until: s.scans[author]?.until ?? null, before, top, at: now().toISOString() }
    })
    return { found, scanned, caughtUp }
  }

  const getSettings = async () => (await readState()).settings

  // Every key is checked before anything is written, so a refused patch changes nothing
  const updateSettings = async (patch) => {
    if (!isPlainObject(patch)) throw new HttpError(400, 'The settings must be an object')
    for (const [key, value] of Object.entries(patch)) {
      const problem = settingProblem(key, value)
      if (problem) throw new HttpError(400, problem)
    }
    const state = await updateState((s) => {
      const { amounts, ...rest } = patch
      Object.assign(s.settings, rest)
      if (amounts) for (const [kind, amount] of Object.entries(amounts)) s.settings.amounts[kind] = amountText(amount)
      for (const [kind, amount] of Object.entries(s.settings.amounts)) {
        if (fractionDigits(amount) > s.settings.decimals) throw new HttpError(400, `amounts.${kind} has more decimal places than the mint's ${s.settings.decimals}`)
      }
    })
    quotes.clear() // a quote names the settings it was made with
    return state.settings
  }

  // What the burn routes need before anything is read from the wallet: burning on, the wallet usable, the record held,
  // and either signed by a wallet on this server (an author burn) or, with `backer`, another author's record backed
  // from a wallet on this server (an endorsement, ADR 0036). Resolves { settings, entry, burner }.
  const burnable = async (cid, backer) => {
    const { settings } = await readState()
    if (!settings.burning) throw new HttpError(409, BURNING_OFF)
    const missing = wallet.available()
    if (missing) throw new HttpError(409, missing)
    const entry = await requireHeld(cid)
    if (backer === undefined || backer === null || backer === '') {
      if (!wallet.holds(entry.author)) throw new HttpError(409, 'Only a record signed by a wallet on this server can be burned for; back another author\'s record from one of your wallets instead')
      return { settings, entry, burner: entry.author }
    }
    if (typeof backer !== 'string' || !BASE58_KEY.test(backer)) throw new HttpError(400, 'backer must be the base58 address of a wallet on this server')
    if (wallet.holds(entry.author)) throw new HttpError(409, 'This record was signed by a wallet on this server: burn for it as its author, not as a backer')
    if (!wallet.holds(backer)) throw new HttpError(409, 'Back a record only from a wallet on this server')
    return { settings, entry, burner: backer }
  }

  /**
   * The exact burn the owner is asked to confirm. With `backer`, the burn backs another author's record from that
   * wallet of this server (an endorsement, at least the note minimum, ADR 0036). 409 when burning is off, the record
   * is not this server's (or, backing, is), the wallet's RPC is on another network than burns count on, or the wallet
   * holds too little.
   */
  const quote = async (cid, { amount, backer } = {}) => {
    await load()
    const { settings, entry, burner } = await burnable(cid, backer)
    const backing = burner !== entry.author
    const minimum = backing ? settings.amounts.annotate : settings.amounts[entry.kind]
    const chosen = amount === undefined || amount === null || amount === '' ? minimum : amountText(amount)
    if (typeof chosen !== 'string' || !AMOUNT.test(chosen)) throw new HttpError(400, 'amount must be a positive number')
    if (fractionDigits(chosen) > settings.decimals) throw new HttpError(400, `amount has at most ${settings.decimals} decimal places`)
    const amountRaw = toRaw(chosen, settings.decimals)
    if (amountRaw < toRaw(minimum, settings.decimals)) {
      throw new HttpError(400, backing ? `Backing a record burns at least ${minimum}; less does not count` : `A ${entry.kind} record burns at least ${minimum}`)
    }
    if (amountRaw > MAX_BURN * 10n ** BigInt(settings.decimals)) throw new HttpError(400, `One burn is at most ${MAX_BURN}`)
    const context = await withTimeout(wallet.burnContext({ owner: burner, mint: settings.mint }), RPC_TIMEOUT_MS, 'The wallet\'s Solana RPC did not answer in time')
      .catch((err) => {
        if (err instanceof HttpError) throw err
        log(`⚠️ Record burn quote: the wallet RPC could not be read (${err?.code || err?.name || 'error'})`)
        throw new HttpError(503, 'The wallet\'s Solana RPC could not be read; try again later')
      })
    const network = networkOfGenesis(context.genesisHash)
    if (network !== settings.network) throw new HttpError(409, `The wallet's Solana RPC is on ${network}, but burns count on ${settings.network}. Change the wallet RPC or the burn network first.`)
    if (context.decimals !== settings.decimals) throw new HttpError(409, `The mint has ${context.decimals} decimals, but the burn settings say ${settings.decimals}`)
    if (context.balanceRaw < amountRaw) {
      throw new HttpError(409, `The wallet holds ${toWhole(context.balanceRaw, settings.decimals)}, less than the ${chosen} to burn`)
    }
    const offer = {
      id: crypto.randomBytes(16).toString('hex'),
      cid,
      kind: entry.kind,
      amount: chosen,
      amountRaw: amountRaw.toString(),
      decimals: settings.decimals,
      mint: settings.mint,
      wallet: burner,
      // Backing someone else's record: the wallet burns for a record it did not sign, by `author`
      backing,
      author: entry.author,
      network,
      memo: burnMemo(cid),
      balance: toWhole(context.balanceRaw, settings.decimals),
      balanceAfter: toWhole(context.balanceRaw - amountRaw, settings.decimals),
      tokenProgram: context.tokenProgram,
      genesisHash: context.genesisHash,
      expiresAt: new Date(now().getTime() + QUOTE_TTL_MS).toISOString()
    }
    await quotes.getOrSet(offer.id, QUOTE_TTL_MS, async () => offer)
    const { tokenProgram, genesisHash, ...shown } = offer
    return shown
  }

  // Spend a quote: it can be used once, and only for the record it was made for
  const takeQuote = async (id, cid) => {
    const offer = typeof id === 'string' ? await quotes.getOrSet(id, 0, async () => null) : null
    if (offer) quotes.delete(id)
    if (!offer || offer.cid !== cid) throw new HttpError(409, 'This burn quote expired or was already used; ask for a new one')
    return offer
  }

  /**
   * Burn as quoted. `confirm` must repeat the quote's amount, mint, wallet and network exactly: what the owner saw is
   * what is burned. The signature is written to the ledger before the transaction is sent. Resolves { tx, state,
   * explorerUrl, quote }: state is the proof's (pending until the burn is finalized, then verified).
   */
  const burnNow = async (cid, { quoteId, confirm } = {}) => {
    await load()
    const offer = await takeQuote(quoteId, cid)
    const { settings, burner } = await burnable(cid, offer.backing ? offer.wallet : undefined)
    const same = isPlainObject(confirm) && ['amount', 'mint', 'wallet', 'network'].every((k) => confirm[k] === offer[k])
    if (!same) throw new HttpError(400, 'The confirmation does not match the quote: confirm the exact amount, mint, wallet and network')
    if (offer.mint !== settings.mint || offer.network !== settings.network || offer.wallet !== burner) {
      throw new HttpError(409, 'The burn settings changed since the quote; ask for a new one')
    }
    const { signature, state } = await wallet.burnWithMemo({
      owner: offer.wallet,
      mint: offer.mint,
      amountRaw: BigInt(offer.amountRaw),
      decimals: offer.decimals,
      memo: offer.memo,
      tokenProgram: offer.tokenProgram,
      genesisHash: offer.genesisHash,
      onSigned: (tx) => append({ event: 'signed', cid, tx, wallet: offer.wallet, amountRaw: offer.amountRaw })
    })
    log(`🔥 Record ${offer.backing ? 'backing burn' : 'burn'} sent for ${cid}: ${offer.amount} (${state})`)
    // From here the transaction may be on chain: answer with its signature whatever happens, so the owner can check it
    // rather than burn again. A check that cannot be written now is made by the next scheduled run.
    const settle = state === 'failed'
      ? append({ event: 'failed', cid, tx: signature, reason: 'The network refused the transaction; nothing was burned', network: offer.network })
      : verify(cid, signature)
    await Promise.resolve(settle).catch((err) => log(`⚠️ Record burn ${signature} could not be checked yet (${err?.code || err?.name || 'error'})`))
    const proof = proofs.get(keyOf(cid, signature))
    return { tx: signature, state: proof?.state ?? 'pending', sent: state, explorerUrl: explorerUrl(signature, offer.network), amount: offer.amount, backing: offer.backing }
  }
  const burn = (cid, options) => {
    const run = burning.then(() => burnNow(cid, options))
    burning = run.catch(() => {})
    return run
  }

  // Whether a held record's verified burn meets the minimum for its kind, after a chain scan of its author (at most
  // one every SCAN_AGAIN_MS per author, and none when verification is off). The mirror asks before it proposes.
  const scanned = createTtlCache({ maxSize: 1000, now: () => now().getTime() })
  const meetsMinimum = async (cid) => {
    const entry = await heldRecord(cid)
    if (!entry) return false
    await scanned.getOrSet(entry.author, SCAN_AGAIN_MS, () => discover(entry.author).catch((err) => {
      log(`⚠️ Record burn scan failed (${err?.code || err?.name || 'error'})`)
      return null
    }))
    return (await getBurnWeight(cid)).meetsMinimum
  }

  // A held record's burns: its weight and every proof the ledger holds for it
  const recordBurns = async (cid) => {
    await load()
    const entry = await requireHeld(cid)
    const { settings } = await readState()
    const list = [...(byCid.get(cid) ?? [])].map((key) => proofView(proofs.get(key), settings))
    return { cid, kind: entry.kind, author: entry.author, weight: weightOf(cid, settings, entry.kind), proofs: list }
  }

  // The settings, what the read-only RPC is on, and (`withAddresses`, for the owner) the wallets of this server a
  // record can be backed from (public addresses and labels), for the settings card and the burn dialogs
  const overview = async ({ withAddresses = false } = {}) => {
    const settings = await getSettings()
    const network = settings.verify ? await rpcNetwork() : null
    const walletMissing = wallet.available()
    return {
      settings,
      rpc: { network, matches: network === settings.network },
      wallet: {
        available: !walletMissing,
        reason: walletMissing || null,
        ...(withAddresses && { addresses: walletMissing ? [] : (wallet.addresses?.() ?? []) })
      }
    }
  }

  // The scheduled run: pending proofs first, then the chain scan of the authors of held records whose last scan is
  // oldest (never scanned first), at most DISCOVER_AUTHORS_PER_RUN, each at most once every DISCOVER_EVERY_MS
  const runOnce = async ({ signal } = {}) => {
    const { settings, scans } = await readState()
    if (!settings.verify) return { skipped: 'Verification is off' }
    const verified = await verifyPending()
    const authors = [...new Set((await store.list()).map((e) => e.author))].filter((a) => BASE58_KEY.test(a))
    const due = authors
      .map((author) => ({ author, at: scans[author]?.at ?? '', resume: Boolean(scans[author]?.before) }))
      // A scan that stopped early resumes on the next run; one that caught up waits DISCOVER_EVERY_MS
      .filter(({ at, resume }) => !at || resume || now().getTime() - Date.parse(at) >= DISCOVER_EVERY_MS)
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
      .slice(0, DISCOVER_AUTHORS_PER_RUN)
    let found = 0
    let failed = 0
    for (const { author } of due) {
      if (signal?.aborted) break
      const result = await discover(author).catch((err) => {
        log(`⚠️ Record burn scan failed (${err?.code || err?.name || 'error'})`)
        return null
      })
      if (result) found += result.found
      else failed++
    }
    return { verified, scanned: due.length, found, failed }
  }

  let jobId = null
  const start = () => {
    if (jobId) return
    const { getScheduler } = require('../../scheduler')
    jobId = getScheduler().register({
      id: JOB_ID,
      name: 'Find and verify record burns',
      owner: 'core',
      feature: 'federation',
      schedule: { type: 'interval', everyMs: JOB_EVERY_MS },
      run: (ctx) => runOnce({ signal: ctx.signal })
    }).id
  }
  const stop = () => {
    if (!jobId) return
    require('../../scheduler').getScheduler().unregister(jobId)
    jobId = null
  }

  return { getBurnWeight, weights, meetsMinimum, reload, recordBurns, addProof, discover, verifyPending, quote, burn, getSettings, updateSettings, overview, runOnce, start, stop }
}

let shared = null
const getRecordBurns = () => {
  if (shared) return shared
  const { getRecordStore } = require('./record-store')
  const tokenGate = require('../token-gate-service')
  const walletService = require('../../wallet/wallet-service')
  const { getFeatureRegistry } = require('../../feature-registry')
  let connection = null
  const conn = () => (connection ||= tokenGate.rpcConnection(tokenGate.rpcUrlFromEnv(process.env)))
  shared = createRecordBurns({
    store: getRecordStore(),
    rpc: {
      getGenesisHash: () => conn().getGenesisHash(),
      getParsedTransaction: (sig, options) => conn().getParsedTransaction(sig, options),
      getSignaturesForAddress: (address, options, commitment) => {
        const { PublicKey } = require('@solana/web3.js')
        return conn().getSignaturesForAddress(new PublicKey(address), options, commitment)
      }
    },
    wallet: {
      holds: (address) => walletService.getWalletGroups().some((group) => group.addresses.some((a) => a.publicKey === address)),
      addresses: () => walletService.getWalletGroups().flatMap((group) => group.addresses.map((a) => ({ publicKey: a.publicKey, label: a.label || group.name || null }))),
      available: () => (getFeatureRegistry().isEnabled('wallet') ? null : 'The wallet feature is off, so nothing can be burned.'),
      burnContext: walletService.burnContext,
      burnWithMemo: walletService.burnWithMemo
    }
  })
  return shared
}

const stop = () => shared?.stop()

module.exports = { createRecordBurns, getRecordBurns, stop, DEFAULTS, KINDS }
