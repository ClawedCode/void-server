// Opening a sealed message from a peer (FederationService.sealMessage made it): one implementation for the
// /message route (direct HTTP) and for sealed envelopes that arrive through the relay hub. The envelope is
// { fromServerId, encrypted: { nonce, ciphertext, encoding? }, signature }; it is accepted only from a known
// peer that is not blocked, signed with the key on record for that peer, decryptable with this server's key, at
// most 5 minutes old or ahead, and once. Plugin messages and their replies are encoded base64 (sized for
// their payload limit) and every other type base58; an envelope whose encoding does not match its type is
// refused.
//
// A plugin message is answered with a sealed reply (sealReply): encrypted to the sender, signed by this server
// and naming the nonce of the request it answers, so a server or relay hub on the path can neither read it nor
// make one up, and a reply to one request cannot be passed off as the reply to another (openReply).
const { proofTimestamp, isFresh, useProofOnce } = require('./peer-trust');
const { PLUGIN_TYPES, RESPONSE_TYPE, MAX_SEALED_BASE64 } = require('./plugin-message-hook');

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{1,20000}$/;
const BASE64 = new RegExp(`^[A-Za-z0-9+/]{1,${MAX_SEALED_BASE64}}={0,2}$`);
const isBase58 = (value) => typeof value === 'string' && BASE58.test(value);
const isBase64 = (value) => typeof value === 'string' && value.length % 4 === 0 && BASE64.test(value);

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
  const { encoding } = encrypted;
  const encoded = encoding === 'base64' ? isBase64 : encoding === undefined ? isBase58 : null;
  if (typeof fromServerId !== 'string' || !encoded || !encoded(encrypted.nonce) || !encoded(encrypted.ciphertext) || !isBase58(signature)) {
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

  // The signature covers the whole encrypted object, its encoding included
  if (!peer.publicKey || !federation.verify(encrypted, signature, peer.publicKey)) {
    console.log(`❌ Invalid signature from ${fromServerId}`);
    return refuse(401, 'Invalid signature');
  }

  if (peer.trustLevel === 'blocked') {
    console.log(`❌ Message from ${fromServerId} refused: blocked`);
    return refuse(403, 'Peer is blocked');
  }

  const message = federation.decrypt(encrypted, peer.publicKey);
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    console.log(`❌ Failed to decrypt message from ${fromServerId}`);
    return refuse(400, 'Decryption failed');
  }
  if ((encrypted.encoding === 'base64') !== PLUGIN_TYPES.has(message.type)) {
    console.log(`❌ Message from ${fromServerId} refused: ${String(message.type).slice(0, 40)} sealed as ${encrypted.encoding || 'base58'}`);
    return refuse(400, 'Plugin messages are sealed base64, other messages base58');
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

/**
 * The answer to the plugin message `request` (an envelope this server opened) from `peer`, sealed for that
 * peer: { success: true, sealedResponse } to send back, or { success: false, error } when it cannot be sealed.
 */
function sealReply(federation, peer, request, response) {
  const sealed = federation.sealMessage(peer.serverId, { ...response, type: RESPONSE_TYPE, inReplyTo: request.encrypted.nonce });
  return sealed.envelope ? { success: true, sealedResponse: sealed.envelope } : { success: false, error: 'The answer could not be sealed' };
}

/**
 * Read `data`, what `serverId` answered to the plugin message this server sealed under `requestNonce`.
 * Only a reply sealed and signed by that peer for that request counts: { ok: true, response }. Anything else is
 * { ok: false, code: 'unsupported' } for the plain answer of an older release, or 'unconfirmed'.
 */
function openReply(federation, serverId, requestNonce, data) {
  const envelope = data?.sealedResponse;
  if (!envelope) {
    // A server that opens the message without knowing the type answers in the clear (older releases cannot
    // decode base64 at all and fail with a 500 instead)
    return data?.success === true && data?.response?.type === 'unknown'
      ? { ok: false, code: 'unsupported', error: 'The peer\'s server does not take plugin messages (an older release)' }
      : { ok: false, code: 'unconfirmed', error: 'The peer\'s answer was not sealed by its server' };
  }
  const opened = envelope.fromServerId === serverId ? openSecureMessage(federation, envelope) : refuse(401, 'sealed by another server');
  const message = opened.ok ? opened.message : null;
  if (!message || message.type !== RESPONSE_TYPE || message.inReplyTo !== requestNonce || message.from !== serverId) {
    console.log(`❌ Reply from ${serverId} not accepted: ${opened.ok ? 'not the answer to this message' : opened.error}`);
    return { ok: false, code: 'unconfirmed', error: 'The peer\'s answer could not be verified' };
  }
  return { ok: true, response: message };
}

module.exports = { openSecureMessage, envelopeError, sealReply, openReply };
