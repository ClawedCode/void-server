// Record burn proofs (ADR 0027): an SPL token burn on Solana whose memo names one record CID. The transaction is the
// proof. It is signed by the wallet that burned: the record's author (ADR 0027), or another wallet backing the record
// (an endorsement, ADR 0036). Anyone holding the record and the transaction signature can check it against the chain;
// no peer's word is needed and record format v1 is not touched. Everything here is pure: it reads a parsed
// transaction (web3.js getParsedTransaction, jsonParsed) and says whether, how much and by whom it burned for a record.
const { isRecordCid } = require('./record-format')

const BURN_MEMO_PREFIX = 'void-burn:v1:'
// SPL Memo v2 and v1: getParsedTransaction names both `spl-memo` and parses the memo to a string
const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
const MEMO_PROGRAM_IDS = new Set([MEMO_PROGRAM_ID, 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo'])
const TOKEN_PROGRAM_IDS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'])
const BURN_TYPES = new Set(['burn', 'burnChecked'])
// The CIDs named by void-burn memos in a signature list's memo field ("[57] void-burn:v1:bafk...; [3] gm")
const MEMO_CID = /void-burn:v1:(bafkrei[a-z2-7]{52})/g
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/

// Solana clusters by genesis hash. Any other genesis is a local or private cluster: `localnet`.
const NETWORKS = Object.freeze({
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  testnet: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY'
})
const NETWORK_NAMES = [...Object.keys(NETWORKS), 'localnet']
const networkOfGenesis = (hash) => Object.keys(NETWORKS).find((name) => NETWORKS[name] === hash) ?? 'localnet'

const burnMemo = (cid) => {
  if (!isRecordCid(cid)) throw new Error('Not a record CID')
  return `${BURN_MEMO_PREFIX}${cid}`
}

// The record CIDs a signature list entry's memo names, in order, without repeats
const memoCids = (memo) => (typeof memo === 'string' ? [...new Set([...memo.matchAll(MEMO_CID)].map((m) => m[1]))] : [])

const isSignature = (value) => typeof value === 'string' && SIGNATURE.test(value)

// Whole tokens <-> raw units, exactly: amounts are BigInt in raw units, decimals the mint's
const toRaw = (whole, decimals) => {
  const text = typeof whole === 'number' ? String(whole) : whole
  if (typeof text !== 'string' || !/^\d+(\.\d+)?$/.test(text)) throw new Error('An amount is a positive decimal number')
  const [int, frac = ''] = text.split('.')
  if (frac.length > decimals) throw new Error(`An amount has at most ${decimals} decimal places`)
  return BigInt(int) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0')
}
const toWhole = (raw, decimals) => Number(BigInt(raw)) / 10 ** decimals
// The exact decimal text of a raw amount, e.g. 1250500000n with 6 decimals -> '1250.5' (no float on the way)
const toDecimalString = (raw, decimals) => {
  const unit = 10n ** BigInt(decimals)
  const value = BigInt(raw)
  const frac = (value % unit).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${value / unit}${frac ? `.${frac}` : ''}`
}

const str = (value) => (value === null || value === undefined ? '' : String(value)) // PublicKey -> base58
const programOf = (ix) => str(ix?.programId)

/**
 * What a finalized transaction burned for a record. `parsed` is getParsedTransaction's answer; the burn counts only
 * when the transaction succeeded and its top-level instructions carry exactly one void-burn memo, naming `cid`. A
 * wallet's amount is the sum of the top-level burn and burnChecked instructions of `mint` with that wallet as their
 * authority, and only a wallet that signed the transaction burns (a checked burn must give the mint's decimals).
 * Burns in inner instructions (made by another program) do not count: the burner's own instruction is the signal.
 *
 * Whose burn it is: the record's `author`'s when the author signed and burned (an author burn, ADR 0027); otherwise
 * another wallet's, an endorsement (ADR 0036). `burner`, when given, is the only wallet that may be that other one
 * (the wallet a chain scan read, or the wallet this server burned from); when not, exactly one wallet besides the
 * author may have burned. The author is never an endorser.
 * Resolves { ok: true, raw (BigInt), burner, endorsement, slot, blockTime } or { ok: false, error }.
 */
const burnOfTransaction = (parsed, { cid, author, burner = null, mint, decimals }) => {
  if (!parsed || typeof parsed !== 'object' || !parsed.transaction?.message) return { ok: false, error: 'not a transaction' }
  if (!parsed.meta || parsed.meta.err !== null) return { ok: false, error: 'the transaction failed' }
  const { message } = parsed.transaction
  const instructions = Array.isArray(message.instructions) ? message.instructions : []
  const memos = instructions
    .filter((ix) => MEMO_PROGRAM_IDS.has(programOf(ix)) && typeof ix.parsed === 'string' && ix.parsed.startsWith(BURN_MEMO_PREFIX))
    .map((ix) => ix.parsed)
  if (memos.length === 0) return { ok: false, error: 'no void-burn memo' }
  if (memos.length > 1) return { ok: false, error: 'more than one void-burn memo' }
  if (memos[0] !== `${BURN_MEMO_PREFIX}${cid}`) return { ok: false, error: 'the memo names another record' }
  const keys = Array.isArray(message.accountKeys) ? message.accountKeys : []
  const signers = new Set(keys.filter((k) => k?.signer === true).map((k) => str(k.pubkey)))
  const burned = new Map() // signing wallet -> raw units it burned
  for (const ix of instructions) {
    if (!TOKEN_PROGRAM_IDS.has(programOf(ix)) || !BURN_TYPES.has(ix.parsed?.type)) continue
    const info = ix.parsed.info ?? {}
    const authority = str(info.authority)
    if (str(info.mint) !== mint || !signers.has(authority)) continue
    if (ix.parsed.type === 'burnChecked' && info.tokenAmount?.decimals !== decimals) continue
    const amount = ix.parsed.type === 'burnChecked' ? info.tokenAmount?.amount : info.amount
    if (typeof amount !== 'string' || !/^\d+$/.test(amount) || BigInt(amount) === 0n) continue
    burned.set(authority, (burned.get(authority) ?? 0n) + BigInt(amount))
  }
  const at = { slot: Number.isInteger(parsed.slot) ? parsed.slot : null, blockTime: Number.isInteger(parsed.blockTime) ? parsed.blockTime : null }
  if (burned.has(author)) return { ok: true, raw: burned.get(author), burner: author, endorsement: false, ...at }
  if (burner === author) return { ok: false, error: 'no burn of the token by the record author' }
  if (burner) return burned.has(burner) ? { ok: true, raw: burned.get(burner), burner, endorsement: true, ...at } : { ok: false, error: 'no burn of the token by the wallet that was read' }
  const others = [...burned.keys()]
  if (others.length === 0) return { ok: false, error: 'no burn of the token by a wallet that signed it' }
  if (others.length > 1) return { ok: false, error: 'burns by more than one wallet besides the author' }
  return { ok: true, raw: burned.get(others[0]), burner: others[0], endorsement: true, ...at }
}

module.exports = {
  BURN_MEMO_PREFIX,
  MEMO_PROGRAM_ID,
  NETWORKS,
  NETWORK_NAMES,
  networkOfGenesis,
  burnMemo,
  memoCids,
  isSignature,
  toRaw,
  toWhole,
  toDecimalString,
  burnOfTransaction
}
