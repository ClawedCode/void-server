// The transaction that burns tokens for a published record (ADR 0027): one BurnChecked instruction from the owner's
// associated token account and one SPL Memo instruction carrying the memo, which the owner signs as well. Building
// it needs no RPC (the caller gives the token program and a recent blockhash), so it can be checked byte for byte.
const { PublicKey, Transaction, TransactionInstruction } = require('@solana/web3.js')
const { createBurnCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = require('@solana/spl-token')
const { MEMO_PROGRAM_ID } = require('../federation/records/record-burn-format')

const TOKEN_PROGRAMS = [TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]

/**
 * @param {object} p
 * @param {string} p.owner the wallet that burns, signs and pays the fee (base58)
 * @param {string} p.mint the token mint (base58)
 * @param {bigint} p.amountRaw raw units to burn, above 0
 * @param {number} p.decimals the mint's decimals
 * @param {string} p.memo the memo text
 * @param {string} p.tokenProgram the program that owns the mint (Token or Token-2022)
 * @param {string} p.recentBlockhash
 * @returns {Transaction} unsigned
 */
function buildBurnTransaction({ owner, mint, amountRaw, decimals, memo, tokenProgram, recentBlockhash }) {
  if (typeof amountRaw !== 'bigint' || amountRaw <= 0n) throw new Error('The burn amount must be above 0')
  if (!TOKEN_PROGRAMS.includes(tokenProgram)) throw new Error('The mint is not owned by a token program')
  const ownerKey = new PublicKey(owner)
  const mintKey = new PublicKey(mint)
  const programId = new PublicKey(tokenProgram)
  const account = getAssociatedTokenAddressSync(mintKey, ownerKey, false, programId)
  const transaction = new Transaction({ feePayer: ownerKey, recentBlockhash })
  transaction.add(createBurnCheckedInstruction(account, mintKey, ownerKey, amountRaw, decimals, [], programId))
  transaction.add(new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [{ pubkey: ownerKey, isSigner: true, isWritable: false }],
    data: Buffer.from(memo, 'utf8')
  }))
  return transaction
}

module.exports = { buildBurnTransaction, TOKEN_PROGRAMS }
