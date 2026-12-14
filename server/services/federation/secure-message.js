// Opening a sealed message from a peer (FederationService.sealMessage made it): one implementation for the
// /message route (direct HTTP) and for sealed envelopes that arrive through the relay hub. The envelope is
// { fromServerId, encrypted: { nonce, ciphertext }, signature }; it is accepted only from a known peer that
// is not blocked, signed with the key on record for that peer, decryptable with this server's key, at most
// 5 minutes old or ahead, and once.
const { proofTimestamp, isFresh, useProofOnce } = require('./peer-trust');

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{1,20000}$/;
const isBase58 = (value) => typeof value === 'string' && BASE58.test(value);

const refuse = (status, error) => ({ ok: false, status, error });

/**
 * Why `body` is not a sealed envelope at all, as { ok: false, status: 400, error }, or null. Checked before
 * anything else, so a malformed request never loads the federation service (or starts federation).
 */
function envelopeError(body) {
  const { fromServerId, encrypted, signature } = body || {};
  if (!fromServerId || !encrypted || !signature) {
    return refuse(400, 'fromServerId, encrypted, and signature required');
  }
  if (typeof fromServerId !== 'string' || !isBase58(encrypted.nonce) || !isBase58(encrypted.ciphertext) || !isBase58(signature)) {
    return refuse(400, 'Malformed sealed message');
  }
  return null;
}

/**
 * Open `body`, a sealed envelope, for this server.
 * @param {object} federation - The federation service (getPeer, verify, decrypt)
 * @param {object} body - The envelope as received
 * @returns {{ ok: true, message: object, peer: object } | { ok: false, status: number, error: string }}
 */
function openSecureMessage(federation, body) {
  const malformed = envelopeError(body);
  if (malformed) return malformed;
  const { fromServerId, encrypted, signature } = body;

  const peer = federation.getPeer(fromServerId);
  if (!peer) {
    return refuse(404, 'Unknown peer');
  }

  if (!peer.publicKey || !federation.verify(encrypted, signature, peer.publicKey)) {
    console.log(`❌ Invalid signature from ${fromServerId}`);
    return refuse(401, 'Invalid signature');
  }

  if (peer.trustLevel === 'blocked') {
    console.log(`❌ Message from ${fromServerId} refused: blocked`);
    return refuse(403, 'Peer is blocked');
  }

  const message = federation.decrypt({ nonce: encrypted.nonce, ciphertext: encrypted.ciphertext }, peer.publicKey);
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    console.log(`❌ Failed to decrypt message from ${fromServerId}`);
    return refuse(400, 'Decryption failed');
  }

  // A message carries the time it was made (sealMessage) and is accepted once while that time is fresh: a
  // captured one cannot be sent again, now or later. The nonce it was encrypted under tells messages apart.
  const sentAt = proofTimestamp(message.timestamp);
  const replayed = isFresh(sentAt)
    ? useProofOnce(fromServerId, `message:${encrypted.nonce}`, sentAt)
    : { status: 403, error: 'Message is more than 5 minutes old or ahead: check the clocks of both servers' };
  if (replayed) {
    console.log(`❌ Message from ${fromServerId} refused: ${replayed.error}`);
    return refuse(replayed.status, replayed.error);
  }

  return { ok: true, message, peer };
}

module.exports = { openSecureMessage, envelopeError };
