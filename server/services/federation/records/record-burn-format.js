// Record burn proofs (ADR 0027): an SPL token burn on Solana whose memo names one record CID. The transaction is the
// proof. It is signed by the wallet that burned, which must be the record's author, so anyone holding the record and
// the transaction signature can check it against the chain; no peer's word is needed and record format v1 is not
// touched. Everything here is pure: it reads a parsed transaction (web3.js getParsedTransaction, jsonParsed) and
// says whether, and how much, it burned for a record.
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
 * when the transaction succeeded, its top-level instructions carry exactly one void-burn memo and it names `cid`,
 * and `author` signed it. The amount is the sum of the top-level burn and burnChecked instructions of `mint` with
 * `author` as their authority (a checked burn must give the mint's decimals). Burns in inner instructions (made by
 * another program) do not count: the author's own instruction is the signal.
 * Resolves { ok: true, raw (BigInt), slot, blockTime } or { ok: false, error }.
 */
const burnOfTransaction = (parsed, { cid, author, mint, decimals }) => {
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
  if (!keys.some((k) => str(k?.pubkey) === author && k.signer === true)) return { ok: false, error: 'the record author did not sign it' }
  let raw = 0n
  for (const ix of instructions) {
    if (!TOKEN_PROGRAM_IDS.has(programOf(ix)) || !BURN_TYPES.has(ix.parsed?.type)) continue
    const info = ix.parsed.info ?? {}
    if (str(info.mint) !== mint || str(info.authority) !== author) continue
    if (ix.parsed.type === 'burnChecked' && info.tokenAmount?.decimals !== decimals) continue
    const amount = ix.parsed.type === 'burnChecked' ? info.tokenAmount?.amount : info.amount
    if (typeof amount !== 'string' || !/^\d+$/.test(amount)) continue
    raw += BigInt(amount)
  }
  if (raw === 0n) return { ok: false, error: 'no burn of the token by the record author' }
  return { ok: true, raw, slot: Number.isInteger(parsed.slot) ? parsed.slot : null, blockTime: Number.isInteger(parsed.blockTime) ? parsed.blockTime : null }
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
