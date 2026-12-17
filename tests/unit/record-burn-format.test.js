// Record burn proofs (ADR 0027): what a parsed transaction burned for a record, the memo, amounts, networks, and the
// burn transaction this server builds. Pure: no RPC.
const test = require('node:test')
const assert = require('node:assert/strict')
const { decodeBurnCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = require('@solana/spl-token')
const { PublicKey } = require('@solana/web3.js')
const fmt = require('../../server/services/federation/records/record-burn-format')
const { buildBurnTransaction } = require('../../server/services/wallet/burn-transaction')
const { AUTHOR, OTHER, MINT, CID, CID2, TX, burnIx, memoIx, parsedTx } = require('./helpers/burn-fixtures')

const want = { cid: CID, author: AUTHOR, mint: MINT, decimals: 6 }

test('a burn by the record author with one memo naming the record counts its amount', () => {
  const result = fmt.burnOfTransaction(parsedTx(), want)
  assert.equal(result.ok, true)
  assert.equal(result.raw, 1000000000n)
  assert.equal(result.slot, 1234)
  assert.equal(result.blockTime, 1765000000)
})

test('several burns by the author in one transaction add up; plain burn counts too', () => {
  const tx = parsedTx({ instructions: [burnIx({ amount: '5' }), burnIx({ type: 'burn', amount: '7' }), memoIx(`void-burn:v1:${CID}`)] })
  assert.equal(fmt.burnOfTransaction(tx, want).raw, 12n)
})

test('a Token-2022 burn of the mint counts', () => {
  const tx = parsedTx({ instructions: [burnIx({ program: TOKEN_2022_PROGRAM_ID.toBase58() }), memoIx(`void-burn:v1:${CID}`)] })
  assert.equal(fmt.burnOfTransaction(tx, want).ok, true)
})

test('a transaction that does not prove a burn for the record is refused with the reason', () => {
  const cases = [
    [parsedTx({ err: { InstructionError: [0, 'Custom'] } }), 'the transaction failed'],
    [parsedTx({ instructions: [burnIx()] }), 'no void-burn memo'],
    [parsedTx({ instructions: [burnIx(), memoIx(`void-burn:v1:${CID}`), memoIx(`void-burn:v1:${CID2}`)] }), 'more than one void-burn memo'],
    [parsedTx({ instructions: [burnIx(), memoIx(`void-burn:v1:${CID2}`)] }), 'the memo names another record'],
    [parsedTx({ instructions: [burnIx(), memoIx(`void-burn:v1:${CID} extra`)] }), 'the memo names another record'],
    // A burn whose authority did not sign the transaction is no one's burn
    [parsedTx({ signers: [OTHER] }), 'no burn of the token by a wallet that signed it'],
    [parsedTx({ instructions: [burnIx({ mint: OTHER }), memoIx(`void-burn:v1:${CID}`)] }), 'no burn of the token by a wallet that signed it'],
    [parsedTx({ instructions: [burnIx({ decimals: 9 }), memoIx(`void-burn:v1:${CID}`)] }), 'no burn of the token by a wallet that signed it'],
    [parsedTx({ instructions: [burnIx({ program: OTHER }), memoIx(`void-burn:v1:${CID}`)] }), 'no burn of the token by a wallet that signed it'],
    [parsedTx({ instructions: [burnIx({ amount: '0' }), memoIx(`void-burn:v1:${CID}`)] }), 'no burn of the token by a wallet that signed it'],
    [null, 'not a transaction'],
    [{ meta: { err: null } }, 'not a transaction']
  ]
  for (const [tx, error] of cases) assert.deepEqual(fmt.burnOfTransaction(tx, want), { ok: false, error })
})

const THIRD = '7UX2i7SucgLMQcfZ75s3VXmZZY4YRUyJN9X1RgfMoDUi'

test('a burn by another wallet that signed it is an endorsement, never the author\'s burn', () => {
  const backed = parsedTx({ instructions: [burnIx({ authority: OTHER, amount: '200000000' }), memoIx(`void-burn:v1:${CID}`)], signers: [OTHER] })
  assert.deepEqual(fmt.burnOfTransaction(backed, want), { ok: true, raw: 200000000n, burner: OTHER, endorsement: true, slot: 1234, blockTime: 1765000000 })
  // The author's own burn is the author's, whoever else burned beside it
  const both = parsedTx({ instructions: [burnIx({ amount: '5' }), burnIx({ authority: OTHER, amount: '7' }), memoIx(`void-burn:v1:${CID}`)], signers: [AUTHOR, OTHER] })
  assert.deepEqual(fmt.burnOfTransaction(both, want), { ok: true, raw: 5n, burner: AUTHOR, endorsement: false, slot: 1234, blockTime: 1765000000 })
  assert.equal(fmt.burnOfTransaction(parsedTx(), want).endorsement, false)
  // The author co-signing does not make another wallet's burn the author's
  const cosigned = parsedTx({ instructions: [burnIx({ authority: OTHER }), memoIx(`void-burn:v1:${CID}`)], signers: [AUTHOR, OTHER] })
  assert.equal(fmt.burnOfTransaction(cosigned, want).burner, OTHER)
})

test('a named burner must be the one that burned; without one, only a single other wallet may have', () => {
  const backed = parsedTx({ instructions: [burnIx({ authority: OTHER }), memoIx(`void-burn:v1:${CID}`)], signers: [OTHER] })
  assert.equal(fmt.burnOfTransaction(backed, { ...want, burner: OTHER }).ok, true)
  assert.deepEqual(fmt.burnOfTransaction(backed, { ...want, burner: THIRD }), { ok: false, error: 'no burn of the token by the wallet that was read' })
  // Reading the author's own list finds the author's burns only
  assert.deepEqual(fmt.burnOfTransaction(backed, { ...want, burner: AUTHOR }), { ok: false, error: 'no burn of the token by the record author' })
  const two = parsedTx({ instructions: [burnIx({ authority: OTHER }), burnIx({ authority: THIRD }), memoIx(`void-burn:v1:${CID}`)], signers: [OTHER, THIRD] })
  assert.deepEqual(fmt.burnOfTransaction(two, want), { ok: false, error: 'burns by more than one wallet besides the author' })
  assert.equal(fmt.burnOfTransaction(two, { ...want, burner: THIRD }).burner, THIRD)
})

test('other memos beside the void-burn one are allowed; a memo from another program is not a memo', () => {
  const extra = parsedTx({ instructions: [memoIx('gm'), burnIx(), memoIx(`void-burn:v1:${CID}`)] })
  assert.equal(fmt.burnOfTransaction(extra, want).ok, true)
  const fake = parsedTx({ instructions: [burnIx(), { program: 'other', programId: OTHER, parsed: `void-burn:v1:${CID}` }] })
  assert.deepEqual(fmt.burnOfTransaction(fake, want), { ok: false, error: 'no void-burn memo' })
})

test('the memo names one record CID; memo fields of a signature list give their CIDs', () => {
  assert.equal(fmt.burnMemo(CID), `void-burn:v1:${CID}`)
  assert.throws(() => fmt.burnMemo('not-a-cid'))
  assert.deepEqual(fmt.memoCids(`[72] void-burn:v1:${CID}; [2] gm; [72] void-burn:v1:${CID2}; [72] void-burn:v1:${CID}`), [CID, CID2])
  assert.deepEqual(fmt.memoCids(null), [])
  assert.deepEqual(fmt.memoCids('void-burn:v1:bafkreiNOTACID'), [])
})

test('amounts convert between whole tokens and raw units exactly', () => {
  assert.equal(fmt.toRaw('1000', 6), 1000000000n)
  assert.equal(fmt.toRaw('0.000001', 6), 1n)
  assert.equal(fmt.toRaw(2.5, 6), 2500000n)
  assert.equal(fmt.toRaw('123456789012.123456', 6), 123456789012123456n)
  assert.throws(() => fmt.toRaw('0.0000001', 6))
  assert.throws(() => fmt.toRaw('-1', 6))
  assert.throws(() => fmt.toRaw('1e3', 6))
  assert.equal(fmt.toWhole(2500000n, 6), 2.5)
  assert.equal(fmt.toWhole('1000000000', 6), 1000)
  assert.equal(fmt.toDecimalString(1250500000n, 6), '1250.5')
  assert.equal(fmt.toDecimalString('1000000000', 6), '1000')
  assert.equal(fmt.toDecimalString('1', 6), '0.000001')
  assert.equal(fmt.toDecimalString('0', 6), '0')
  assert.equal(fmt.toDecimalString('9007199254740993000001', 6), '9007199254740993.000001')
  assert.equal(fmt.toDecimalString('42', 0), '42')
})

test('a network is named by its genesis hash; any other is localnet', () => {
  assert.equal(fmt.networkOfGenesis('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'), 'mainnet-beta')
  assert.equal(fmt.networkOfGenesis('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'), 'devnet')
  assert.equal(fmt.networkOfGenesis('anything else'), 'localnet')
})

test('transaction signatures are base58 of 64 to 88 characters', () => {
  assert.equal(fmt.isSignature(TX), true)
  assert.equal(fmt.isSignature('0'.repeat(88)), false)
  assert.equal(fmt.isSignature('abc'), false)
  assert.equal(fmt.isSignature(null), false)
})

test('the burn transaction is one BurnChecked from the owner\'s token account and one memo the owner signs', () => {
  const tx = buildBurnTransaction({
    owner: AUTHOR,
    mint: MINT,
    amountRaw: 1000000000n,
    decimals: 6,
    memo: fmt.burnMemo(CID),
    tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
    recentBlockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi'
  })
  assert.equal(tx.feePayer.toBase58(), AUTHOR)
  assert.equal(tx.instructions.length, 2)
  const [burn, memo] = tx.instructions
  const decoded = decodeBurnCheckedInstruction(burn, TOKEN_PROGRAM_ID)
  assert.equal(decoded.data.amount, 1000000000n)
  assert.equal(decoded.data.decimals, 6)
  assert.equal(decoded.keys.mint.pubkey.toBase58(), MINT)
  assert.equal(decoded.keys.owner.pubkey.toBase58(), AUTHOR)
  assert.equal(decoded.keys.account.pubkey.toBase58(), getAssociatedTokenAddressSync(new PublicKey(MINT), new PublicKey(AUTHOR)).toBase58())
  assert.equal(memo.programId.toBase58(), fmt.MEMO_PROGRAM_ID)
  assert.equal(memo.data.toString('utf8'), `void-burn:v1:${CID}`)
  assert.deepEqual(memo.keys.map((k) => [k.pubkey.toBase58(), k.isSigner]), [[AUTHOR, true]])
})

test('the burn transaction refuses a zero amount and a mint program that is not a token program', () => {
  const base = { owner: AUTHOR, mint: MINT, decimals: 6, memo: 'm', tokenProgram: TOKEN_PROGRAM_ID.toBase58(), recentBlockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi' }
  assert.throws(() => buildBurnTransaction({ ...base, amountRaw: 0n }), /above 0/)
  assert.throws(() => buildBurnTransaction({ ...base, amountRaw: 1 }), /above 0/)
  assert.throws(() => buildBurnTransaction({ ...base, amountRaw: 1n, tokenProgram: OTHER }), /token program/)
  const t22 = buildBurnTransaction({ ...base, amountRaw: 1n, tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58() })
  assert.equal(t22.instructions[0].programId.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58())
})
