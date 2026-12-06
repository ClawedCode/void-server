/**
 * Void Ritual Signer Helper
 *
 * Parses a Void MUD Convergence Witness receipt (CW1:<epoch>:<hash>:<ts> + p:<serverProof>)
 * and builds the compact 4-line X mention payload once signed by the user's Solana wallet.
 */

const PAYLOAD_RE = /\b(CW1:\d+:[0-9a-f]{8}:\d{10})\b/;
const PROOF_RE = /\bp:([1-9A-HJ-NP-Za-km-z]{80,96})\b/;

function parseRitualReceipt({ receiptText = '', payload = '', serverProof = '' } = {}) {
  let resolvedPayload = String(payload || '').trim();
  let resolvedProof = String(serverProof || '').trim();

  if (receiptText) {
    if (!resolvedPayload) {
      const m = receiptText.match(PAYLOAD_RE);
      if (m) resolvedPayload = m[1];
    }
    if (!resolvedProof) {
      const m = receiptText.match(PROOF_RE);
      if (m) resolvedProof = m[1];
    }
    // Also support `${payload}|${serverProof}` pasted directly
    if (!resolvedProof && receiptText.includes('|')) {
      const [left, right] = receiptText.trim().split('|');
      if (PAYLOAD_RE.test(left) && /^[1-9A-HJ-NP-Za-km-z]{80,96}$/.test(right || '')) {
        resolvedPayload = left.match(PAYLOAD_RE)[1];
        resolvedProof = right.trim();
      }
    }
  }

  if (!PAYLOAD_RE.test(resolvedPayload)) {
    return { valid: false, error: 'Invalid or missing CW1 payload (expected CW1:<epoch>:<hex8>:<timestamp>)' };
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{80,96}$/.test(resolvedProof)) {
    return { valid: false, error: 'Invalid or missing server proof (p:<base58>)' };
  }

  return {
    valid: true,
    payload: resolvedPayload,
    serverProof: resolvedProof,
    signMessage: `${resolvedPayload}|${resolvedProof}`
  };
}

function formatWitnessPost({ payload, serverProof, publicKey, signature }) {
  const xPost = [
    `@ClawedCode ${payload}`,
    `p:${serverProof}`,
    `w:${publicKey}`,
    `s:${signature}`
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
