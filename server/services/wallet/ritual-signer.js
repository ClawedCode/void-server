/**
 * Void Ritual Helper (CW2 + General Ed25519 Attestations)
 *
 * Parses Void MUD server-sealed Convergence Witness proofs (CW2) and
 * formats general signed ritual attestations for X.
 */

const CW2_PAYLOAD_RE = /\b(CW2:(\d+):([0-9a-f]{8}):([1-3]):(\d{10}):([1-9A-HJ-NP-Za-km-z]{32,48}):([a-zA-Z0-9_]{1,15}))\b/;
const PROOF_RE = /\bp:([1-9A-HJ-NP-Za-km-z]{80,96})\b/;

function parseRitualReceipt({ receiptText = '', payload = '', serverProof = '' } = {}) {
  let resolvedPayload = String(payload || '').trim();
  let resolvedProof = String(serverProof || '').trim();

  if (receiptText) {
    if (!resolvedPayload) {
      const m = receiptText.match(CW2_PAYLOAD_RE);
      if (m) resolvedPayload = m[1];
    }
    if (!resolvedProof) {
      const m = receiptText.match(PROOF_RE);
      if (m) resolvedProof = m[1];
    }
  }

  const match = resolvedPayload.match(CW2_PAYLOAD_RE);
  if (!match) {
    return {
      valid: false,
      error: 'Invalid or missing CW2 payload (expected CW2:<epoch>:<hex8>:<seat>:<ts>:<solanaAddress>:<xHandle>)'
    };
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{80,96}$/.test(resolvedProof)) {
    return { valid: false, error: 'Invalid or missing server proof (p:<base58>)' };
  }

  return {
    valid: true,
    payload: match[1],
    epoch: parseInt(match[2], 10),
    sessionHash: match[3],
    seat: parseInt(match[4], 10),
    timestampSec: parseInt(match[5], 10),
    solanaAddress: match[6],
    xHandle: match[7].toLowerCase(),
    serverProof: resolvedProof,
    signMessage: `${match[1]}|${resolvedProof}`
  };
}

function formatWitnessPost({ payload, serverProof }) {
  const xPost = [
    `@ClawedCode ${payload}`,
    `p:${serverProof}`
  ].join('\n');

  return {
    xPost,
    charCount: xPost.length,
    fitsStandardXPost: xPost.length <= 280
  };
}

module.exports = {
  parseRitualReceipt,
  formatWitnessPost
};
