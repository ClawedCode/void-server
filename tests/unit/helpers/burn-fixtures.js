// Fixtures for record burn tests (ADR 0027): parsed Solana transactions in the shape web3.js getParsedTransaction
// answers (jsonParsed), and a record store with a few held records. No RPC, no wallet, no chain.
const crypto = require('crypto')
const bs58 = require('bs58')
const { cidDigest } = require('../../../server/services/federation/records/record-format')

const AUTHOR = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB'
const OTHER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'
const MINT = 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump'
const ACCOUNT = '7UX2i7SucgLMQcfZ75s3VXmZZY4YRUyJN9X1RgfMoDUi'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
// Record CIDs from the format v1 test vectors (record-format.test.js)
const CID = 'bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e'
const CID2 = 'bafkreicjtzb7aaprenoggz7v26xuqp4k4wto47stx4qyfucopalllwy6zi'
const TX = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW'
const TX2 = '4hXTCkRzt9WyecNzV1XPgCDfGAZzQKNxLXgynz5QDuWWPSAZBZSHptvWRL3BjCvzUXRdKvHL2b7yGrRQcWyaqsaB'

const burnIx = ({ type = 'burnChecked', amount = '1000000000', mint = MINT, authority = AUTHOR, decimals = 6, program = TOKEN_PROGRAM } = {}) => ({
  program: 'spl-token',
  programId: program,
  parsed: {
    type,
    info: type === 'burnChecked'
      ? { account: ACCOUNT, mint, authority, tokenAmount: { amount, decimals, uiAmount: Number(amount) / 10 ** decimals } }
      : { account: ACCOUNT, mint, authority, amount }
  }
})
const memoIx = (text) => ({ program: 'spl-memo', programId: MEMO_PROGRAM, parsed: text })

// A finalized transaction: `instructions` top-level, `signers` the signing keys, `err` the meta error
const parsedTx = ({ instructions = [burnIx(), memoIx(`void-burn:v1:${CID}`)], signers = [AUTHOR], err = null, slot = 1234, blockTime = 1765000000 } = {}) => ({
  slot,
  blockTime,
  meta: { err },
  transaction: {
    signatures: [TX],
    message: {
      accountKeys: [...signers.map((pubkey) => ({ pubkey, signer: true, writable: true })), { pubkey: ACCOUNT, signer: false, writable: true }],
      instructions
    }
  }
})

// A distinct, well-formed transaction signature for each `n`
const sigOf = (n) => (bs58.default ?? bs58).encode(crypto.createHash('sha512').update(`tx ${n}`).digest())

// A record store holding `records` ([{ cid, kind, author }]) as the burn service reads it
const fakeStore = (records) => ({
  entryByDigest: async (digest) => {
    const found = records.find((r) => cidDigest(r.cid) === digest)
    return found ? { ...found, origin: found.origin ?? 'own' } : null
  },
  list: async () => records.map((r) => ({ ...r }))
})

module.exports = { AUTHOR, OTHER, MINT, ACCOUNT, TOKEN_PROGRAM, MEMO_PROGRAM, CID, CID2, TX, TX2, sigOf, burnIx, memoIx, parsedTx, fakeStore }
