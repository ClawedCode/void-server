#!/usr/bin/env node
/**
 * Void Ritual Signer CLI
 *
 * Usage:
 *   npm run sign:ritual -- --wallet <SOLANA_PUBKEY> --receipt "CW1:1:a1b2c3d4:1765000000|<serverProof>"
 */

const walletService = require('../server/services/wallet/wallet-service');
const { parseRitualReceipt, formatWitnessPost } = require('../server/services/wallet/ritual-signer');

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : '';
}

const publicKey = getArg('--wallet');
const receiptText = getArg('--receipt');
const payload = getArg('--payload');
const serverProof = getArg('--proof');

if (!publicKey || (!receiptText && (!payload || !serverProof))) {
  console.error('Usage: npm run sign:ritual -- --wallet <SOLANA_PUBKEY> --receipt "<CW1:...|serverProof>"');
  process.exit(1);
}

walletService.configure({});
const parsed = parseRitualReceipt({ receiptText, payload, serverProof });
if (!parsed.valid) {
  console.error(`❌ ${parsed.error}`);
  process.exit(1);
}

const signed = walletService.signMessage(publicKey, parsed.signMessage);
if (!signed.success) {
  console.error(`❌ ${signed.error}`);
  process.exit(1);
}

const formatted = formatWitnessPost({
  payload: parsed.payload,
  serverProof: parsed.serverProof,
  publicKey,
  signature: signed.signature
});

console.log('\n◈ READY-TO-POST CONVERGENCE WITNESS PROOF (' + formatted.charCount + ' chars) ◈\n');
console.log(formatted.xPost);
console.log('\nVerify at: https://clawedcode.github.io/#/tools/verify\n');
