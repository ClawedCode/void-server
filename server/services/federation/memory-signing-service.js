/**
 * Memory Signing Service
 *
 * Signs memories with Ed25519 wallet keys for federation authenticity.
 * Uses wallet service for actual signing, adds federation metadata.
 */

const walletService = require('../wallet/wallet-service');
const nacl = require('tweetnacl');
const bs58Pkg = require('bs58');
const bs58 = bs58Pkg.default || bs58Pkg;

/**
 * Sign a memory's content hash with wallet key
 * @param {Object} memory - Memory object with federation.contentHash
 * @param {string} publicKey - Wallet public key to sign with
 * @returns {Object} Memory with added signature fields
 */
function signMemory(memory, publicKey) {
  if (!memory.federation?.contentHash) {
    return { success: false, error: 'Memory missing contentHash' };
  }

  const result = walletService.signMessage(publicKey, memory.federation.contentHash);

  if (!result.success) {
    return { success: false, error: result.error };
  }

  // Add signature to federation metadata
  const signedMemory = {
    ...memory,
    federation: {
      ...memory.federation,
      signature: result.signature,
      signer: publicKey,
      signedAt: new Date().toISOString()
    }
  };

  return { success: true, memory: signedMemory };
}

/**
 * Verify a memory's signature
 * @param {Object} memory - Memory with federation signature
 * @returns {Object} { valid: boolean, error?: string, signer?: string }
 */
function verifyMemorySignature(memory) {
  const { signature, signer, contentHash } = memory.federation || {};
  if (!signature || !signer || !contentHash) {
    return { valid: false, error: 'Missing signature fields' };
  }
  if (![signature, signer, contentHash].every(value => typeof value === 'string')) {
    return { valid: false, error: 'Malformed signature fields' };
  }

  // The fields come from another server: bs58 and nacl throw on text that is not base58 or has the wrong size
  let valid = false;
  try {
    valid = nacl.sign.detached.verify(Buffer.from(contentHash, 'utf-8'), bs58.decode(signature), bs58.decode(signer));
  } catch {
    return { valid: false, error: 'Malformed signature' };
  }

  return { valid, signer, contentHash };
}

/**
 * Sign multiple memories for export
 * @param {Array} memories - Array of memories to sign
 * @param {string} publicKey - Wallet public key
 * @returns {Object} { signed: [], errors: [], total: number }
 */
function signMemoriesForExport(memories, publicKey) {
  const signed = [];
  const errors = [];

  for (const memory of memories) {
    const result = signMemory(memory, publicKey);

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
 * Check if a memory is signed
 * @param {Object} memory - Memory to check
 * @returns {boolean}
 */
function isSigned(memory) {
  return !!(memory.federation?.signature && memory.federation?.signer);
}

module.exports = {
  verifyMemorySignature,
  signMemoriesForExport,
  isSigned
};
