/**
 * Memory Signing Service
 *
 * Signs exported memories and audio tracks with an Ed25519 wallet key for federation authenticity.
 * Uses wallet service for actual signing, adds federation metadata.
 *
 * An item carries two signatures by the same wallet:
 * - `contentSignature`, over the digest of the item's fields (itemDigest in export-integrity.js): the
 *   one an importer checks, since it covers the content it stores.
 * - `signature`, over the content hash alone: what releases up to 0.17.5 and the relay hub check. It
 *   says nothing about fields the content hash leaves out, so an importer accepts it only for an
 *   export that lists no item hashes (FEDERATION_ALLOW_LEGACY_PEERS).
 */

const walletService = require('../wallet/wallet-service');
const nacl = require('tweetnacl');
const bs58Pkg = require('bs58');
const bs58 = bs58Pkg.default || bs58Pkg;

// What the wallet signs for `contentSignature`: never a bare hash, so the signature means nothing elsewhere
const contentMessage = (digest) => `void-federation-item:${digest}`;

/** The wallet exports are signed with (the first address of the first wallet), or null without one */
function defaultSigningWallet() {
  const groups = walletService.getWalletGroups();
  return groups?.[0]?.addresses?.[0]?.publicKey || null;
}

/**
 * Sign an item's content hash and its digest with a wallet key
 * @param {Object} memory - Memory or track with federation.contentHash
 * @param {string} publicKey - Wallet public key to sign with
 * @param {string} digest - itemDigest of the item
 * @returns {Object} { success, memory } with the signature fields added, or { success: false, error }
 */
function signMemory(memory, publicKey, digest) {
  if (!memory.federation?.contentHash) {
    return { success: false, error: 'Memory missing contentHash' };
  }

  const result = walletService.signMessage(publicKey, memory.federation.contentHash);
  const contentResult = result.success ? walletService.signMessage(publicKey, contentMessage(digest)) : result;

  if (!contentResult.success) {
    return { success: false, error: contentResult.error };
  }

  // Add signature to federation metadata
  const signedMemory = {
    ...memory,
    federation: {
      ...memory.federation,
      signature: result.signature,
      contentSignature: contentResult.signature,
      signer: publicKey,
      signedAt: new Date().toISOString()
    }
  };

  return { success: true, memory: signedMemory };
}

// True when `signer` (base58 wallet key) signed `message` as `signature` (base58). The fields come
// from another server: bs58 and nacl throw on text that is not base58 or has the wrong size.
function signedBy(signer, message, signature) {
  try {
    return nacl.sign.detached.verify(Buffer.from(message, 'utf-8'), bs58.decode(signature), bs58.decode(signer));
  } catch {
    return false;
  }
}

/**
 * Verify the wallet signature on a received memory or track.
 * @param {Object} memory - The item, with its federation signature fields
 * @param {Object} expected - What this server worked out, never the item's own claims
 * @param {string} expected.contentHash - The item's content hash, recomputed from its content
 * @param {string|null} expected.digest - itemDigest of the item, or null for an export without item
 *   hashes: only then does the signature over the content hash count
 * @param {string|null} expected.signingWallet - The wallet the signed manifest names
 * @returns {Object} { valid: boolean, error?: string, signer?: string }
 */
function verifyMemorySignature(memory, { contentHash, digest, signingWallet }) {
  const { signer } = memory.federation || {};
  const signature = digest ? memory.federation?.contentSignature : memory.federation?.signature;
  if (!signature || !signer) {
    return { valid: false, error: digest && memory.federation?.signature ? 'Signature does not cover the content (no contentSignature)' : 'Missing signature fields' };
  }
  if (typeof signature !== 'string' || typeof signer !== 'string') {
    return { valid: false, error: 'Malformed signature fields' };
  }
  if (signer !== signingWallet) {
    return { valid: false, error: 'Signed by a wallet the manifest does not name' };
  }

  const valid = signedBy(signer, digest ? contentMessage(digest) : contentHash, signature);
  return valid ? { valid, signer } : { valid, error: 'Invalid signature' };
}

/**
 * Sign multiple memories or tracks for export
 * @param {Array} memories - Items to sign
 * @param {string} publicKey - Wallet public key
 * @param {(item: Object) => string} digestOf - itemDigest of an item
 * @returns {Object} { signed: [], errors: [], total: number }
 */
function signMemoriesForExport(memories, publicKey, digestOf) {
  const signed = [];
  const errors = [];

  for (const memory of memories) {
    const result = signMemory(memory, publicKey, digestOf(memory));

    if (result.success) {
      signed.push(result.memory);
    } else {
      errors.push({
        id: memory.id,
        error: result.error
      });
    }
  }

  return {
    success: errors.length === 0,
    signed,
    errors,
    total: memories.length
  };
}

/**
 * Check if a memory carries a wallet signature of either kind
 * @param {Object} memory - Memory to check
 * @returns {boolean}
 */
function isSigned(memory) {
  const { signature, contentSignature, signer } = memory.federation || {};
  return !!((signature || contentSignature) && signer);
}

module.exports = {
  defaultSigningWallet,
  verifyMemorySignature,
  signMemoriesForExport,
  isSigned
};
