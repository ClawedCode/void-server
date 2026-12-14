// Record burns (ADR 0027): burning $CLAWED for a published record, and finding and verifying the burns of the records
// this server holds. A burn is an SPL token burn whose memo names the record's CID, signed by the record's author; the
// transaction on chain is the proof, so nothing here trusts a peer or the owner's word about one (record-burn-format).
//
// - Burning is real money. It is off until the owner turns it on, and every burn takes two calls: a quote that reads
//   the wallet's network, the mint and the balance and names the exact amount, mint, wallet and network, then the
//   burn itself, which must repeat those four values and spend the quote (single use, 2 minutes).
// - Verification is read-only: transaction signatures (hints) come from this server's own burns, from the owner, and
//   from the chain itself (the signatures of an author's wallet whose memo names a held record); each is checked
//   against the finalized transaction through the token gate's RPC (time limits, no retries). A burn counts only on
//   the configured network and mint.
// - The ledger is data/federation/records/burns.jsonl, appended only: `hint`, `signed`, then one final `verified`,
//   `rejected`, `failed` or `lapsed` per (record, transaction). Settings and the chain scan's place per author live in
//   data/federation/record-burns.json.
// - getBurnWeight(cid) answers { verified, amount, txs, ... } from the ledger alone, with no RPC: governance and the
//   mirror's ranking read it.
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
// by default. Deliberately small; the owner reviews them before anyone burns on mainnet.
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
const MAX_HINTS_PER_RECORD = 32
const SIGNATURE_PAGE = 1000
const MAX_SIGNATURE_PAGES = 3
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
      scans[author] = { until: isSignature(scan.until) ? scan.until : null, at: typeof scan.at === 'string' ? scan.at : null }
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
 * @param {object} deps.wallet holds(address), available() -> reason or null, burnContext({ owner, mint }), burnWithMemo({...})
 */
function createRecordBurns({ store, rpc, wallet, dir = dataPath('federation', 'records'), file = dataPath('federation', 'record-burns.json'), now = () => new Date(), log = console.log }) {
  const ledgerFile = path.join(dir, 'burns.jsonl')
  const proofs = new Map() // `${cid} ${tx}` -> { cid, tx, state, firstAt, at, source?, raw?, burner?, slot?, blockTime?, network?, mint?, error? }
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
      next = { ...base, state: 'verified', raw: line.raw, decimals: line.decimals, burner: line.burner, slot: line.slot ?? null, blockTime: line.blockTime ?? null, network: line.network, mint: line.mint }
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

  // A proof the ledger holds, as the API shows it
  const proofView = (proof, settings) => ({
    tx: proof.tx,
    state: proof.state,
    source: proof.source ?? null,
    at: proof.at,
    ...(proof.state === 'verified' && {
      amount: toWhole(proof.raw, proof.decimals),
      burner: proof.burner,
      blockTime: proof.blockTime,
      network: proof.network,
      counts: proof.network === settings.network && proof.mint === settings.mint
    }),
    ...(proof.error && { error: proof.error }),
    ...(proof.state === 'pending' && transient.has(keyOf(proof.cid, proof.tx)) && { error: transient.get(keyOf(proof.cid, proof.tx)) }),
    explorerUrl: explorerUrl(proof.tx, proof.network ?? settings.network)
  })

  const weightOf = (cid, settings, kind) => {
    let raw = 0n
    const txs = []
    const pending = []
    for (const key of byCid.get(cid) ?? []) {
      const proof = proofs.get(key)
      if (proof.state === 'pending') pending.push(proof.tx)
      if (proof.state !== 'verified' || proof.network !== settings.network || proof.mint !== settings.mint) continue
      raw += BigInt(proof.raw)
      txs.push(proof.tx)
    }
    const minimum = kind ? Number(settings.amounts[kind]) : null
    const amount = toWhole(raw, settings.decimals)
    return {
      verified: raw > 0n,
      amount,
      raw: raw.toString(),
      txs,
      pending,
      minimum,
      meetsMinimum: raw > 0n && minimum !== null && raw >= toRaw(settings.amounts[kind], settings.decimals),
      network: settings.network
    }
  }

  /**
   * The verified burn weight of a record, from the ledger alone (no RPC): { verified, amount (whole tokens), raw,
   * txs (verified transaction signatures), pending, minimum, meetsMinimum, network }. Only burns on the configured
   * network and mint count. A record this server does not hold has no kind, so no minimum.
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

  const hint = async (cid, tx, source) => {
    const key = keyOf(cid, tx)
    if (proofs.has(key)) return false
    if ((byCid.get(cid)?.size ?? 0) >= MAX_HINTS_PER_RECORD) return false
    await append({ event: 'hint', cid, tx, source })
    return true
  }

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
    const fetched = await Promise.resolve()
      .then(() => rpc.getParsedTransaction(tx, { commitment: 'finalized', maxSupportedTransactionVersion: 0 }))
      .then((parsed) => ({ parsed }), (err) => ({ err }))
    if (fetched.err) {
      // The code or name only: an RPC error message can carry the RPC URL and its API key
      log(`⚠️ Record burn check failed (${fetched.err?.code || fetched.err?.name || 'error'})`)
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
    const result = burnOfTransaction(fetched.parsed, { cid, author: entry.author, mint: settings.mint, decimals: settings.decimals })
    if (!result.ok) {
      await append({ event: 'rejected', cid, tx, reason: result.error, network })
      return 'rejected'
    }
    await append({ event: 'verified', cid, tx, raw: result.raw.toString(), decimals: settings.decimals, burner: entry.author, slot: result.slot, blockTime: result.blockTime, network, mint: settings.mint })
    log(`🔥 Record burn verified: ${toWhole(result.raw, settings.decimals)} for ${cid}`)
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
    if (!proofs.has(key) && (byCid.get(cid)?.size ?? 0) >= MAX_HINTS_PER_RECORD) throw new HttpError(409, `A record keeps at most ${MAX_HINTS_PER_RECORD} burn proofs`)
    await hint(cid, tx, 'owner')
    await verify(cid, tx)
    const { settings } = await readState()
    return proofView(proofs.get(key), settings)
  }

  /**
   * Read the chain for burns by `author`: the signatures of the author's wallet since the last scan (at most
   * MAX_SIGNATURE_PAGES pages, finalized, successful), whose memo names a record by that author this server holds.
   * Each is noted and checked. Resolves { found, scanned }.
   */
  const discover = async (author) => {
    if (typeof author !== 'string' || !BASE58_KEY.test(author)) throw new HttpError(400, 'An author is a base58 public key of 32 to 44 characters')
    await load()
    const state = await readState()
    if (!state.settings.verify) return { found: 0, scanned: 0, skipped: 'Verification is off' }
    const until = state.scans[author]?.until ?? undefined
    const signatures = []
    let before
    for (let page = 0; page < MAX_SIGNATURE_PAGES; page++) {
      const batch = await rpc.getSignaturesForAddress(author, { limit: SIGNATURE_PAGE, ...(until && { until }), ...(before && { before }) }, 'finalized')
      if (!Array.isArray(batch) || batch.length === 0) break
      signatures.push(...batch)
      if (batch.length < SIGNATURE_PAGE) break
      before = batch[batch.length - 1].signature
    }
    let found = 0
    for (const entry of signatures) {
      if (entry?.err || !isSignature(entry?.signature)) continue
      for (const cid of memoCids(entry.memo)) {
        const held = await heldRecord(cid)
        if (held?.author !== author) continue
        if (await hint(cid, entry.signature, 'chain')) found++
        await verify(cid, entry.signature)
      }
    }
    const newest = signatures.find((s) => isSignature(s?.signature))?.signature
    await updateState((s) => { s.scans[author] = { until: newest ?? s.scans[author]?.until ?? null, at: now().toISOString() } })
    return { found, scanned: signatures.length }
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

  // What the burn routes need before anything is read from the wallet: burning on, the wallet usable, the record held
  // and signed by a wallet on this server
  const burnable = async (cid) => {
    const { settings } = await readState()
    if (!settings.burning) throw new HttpError(409, BURNING_OFF)
    const missing = wallet.available()
    if (missing) throw new HttpError(409, missing)
    const entry = await requireHeld(cid)
    if (!wallet.holds(entry.author)) throw new HttpError(409, 'Only a record signed by a wallet on this server can be burned for')
    return { settings, entry }
  }

  /**
   * The exact burn the owner is asked to confirm. 409 when burning is off, the record is not this server's, the
   * wallet's RPC is on another network than burns count on, or the wallet holds too little.
   */
  const quote = async (cid, { amount } = {}) => {
    await load()
    const { settings, entry } = await burnable(cid)
    const minimum = settings.amounts[entry.kind]
    const chosen = amount === undefined || amount === null || amount === '' ? minimum : amountText(amount)
    if (typeof chosen !== 'string' || !AMOUNT.test(chosen)) throw new HttpError(400, 'amount must be a positive number')
    if (fractionDigits(chosen) > settings.decimals) throw new HttpError(400, `amount has at most ${settings.decimals} decimal places`)
    const amountRaw = toRaw(chosen, settings.decimals)
    if (amountRaw < toRaw(minimum, settings.decimals)) throw new HttpError(400, `A ${entry.kind} record burns at least ${minimum}`)
    if (amountRaw > MAX_BURN * 10n ** BigInt(settings.decimals)) throw new HttpError(400, `One burn is at most ${MAX_BURN}`)
    const context = await withTimeout(wallet.burnContext({ owner: entry.author, mint: settings.mint }), RPC_TIMEOUT_MS, 'The wallet\'s Solana RPC did not answer in time')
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
      wallet: entry.author,
      network,
      memo: burnMemo(cid),
      balance: toWhole(context.balanceRaw, settings.decimals),
      balanceAfter: toWhole(context.balanceRaw - amountRaw, settings.decimals),
      tokenProgram: context.tokenProgram,
      expiresAt: new Date(now().getTime() + QUOTE_TTL_MS).toISOString()
    }
    await quotes.getOrSet(offer.id, QUOTE_TTL_MS, async () => offer)
    const { tokenProgram, ...shown } = offer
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
    const { settings, entry } = await burnable(cid)
    const same = isPlainObject(confirm) && ['amount', 'mint', 'wallet', 'network'].every((k) => confirm[k] === offer[k])
    if (!same) throw new HttpError(400, 'The confirmation does not match the quote: confirm the exact amount, mint, wallet and network')
    if (offer.mint !== settings.mint || offer.network !== settings.network || offer.wallet !== entry.author) {
      throw new HttpError(409, 'The burn settings changed since the quote; ask for a new one')
    }
    const { signature, state } = await wallet.burnWithMemo({
      owner: offer.wallet,
      mint: offer.mint,
      amountRaw: BigInt(offer.amountRaw),
      decimals: offer.decimals,
      memo: offer.memo,
      tokenProgram: offer.tokenProgram,
      onSigned: (tx) => append({ event: 'signed', cid, tx, wallet: offer.wallet, amountRaw: offer.amountRaw })
    })
    log(`🔥 Record burn sent for ${cid}: ${offer.amount} (${state})`)
    if (state === 'failed') await append({ event: 'failed', cid, tx: signature, reason: 'The network refused the transaction; nothing was burned', network: offer.network })
    else await verify(cid, signature)
    const proof = proofs.get(keyOf(cid, signature))
    return { tx: signature, state: proof.state, sent: state, explorerUrl: explorerUrl(signature, offer.network), amount: offer.amount }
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

  // The settings and what the read-only RPC is on, for the settings card
  const overview = async () => {
    const settings = await getSettings()
    const network = settings.verify ? await rpcNetwork() : null
    const walletMissing = wallet.available()
    return {
      settings,
      rpc: { network, matches: network === settings.network },
      wallet: { available: !walletMissing, reason: walletMissing || null }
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
      .map((author) => ({ author, at: scans[author]?.at ?? '' }))
      .filter(({ at }) => !at || now().getTime() - Date.parse(at) >= DISCOVER_EVERY_MS)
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
      available: () => (getFeatureRegistry().isEnabled('wallet') ? null : 'The wallet feature is off, so nothing can be burned.'),
      burnContext: walletService.burnContext,
      burnWithMemo: walletService.burnWithMemo
    }
  })
  return shared
}

const stop = () => shared?.stop()

module.exports = { createRecordBurns, getRecordBurns, stop, DEFAULTS, KINDS }
