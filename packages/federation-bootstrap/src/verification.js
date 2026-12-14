// Peer verification (challenge-response). A verifying server sends a random challenge and its own
// server ID to POST /api/federation/verify/respond; the peer signs the challenge together with both
// server IDs, so the signature answers this verifier's challenge to this peer and nothing else.
'use strict'

const nacl = require('tweetnacl')
const { bs58, signMessage, verifySignature } = require('./identity')

const VERIFY_PROTOCOL = 2 // 1 signed {challenge, timestamp} and kept the timestamp to itself
const VERIFY_PURPOSE = 'void-federation-peer-verification'
const MAX_CHALLENGE_FIELD = 128

/** A fresh random challenge (32 bytes, base58). Made for one request and never stored. */
const generateChallenge = () => bs58.encode(nacl.randomBytes(32))

/** What the responder signs: the challenge and both server IDs, in this key order. */
const verificationProof = (challenge, verifierId, responderId) =>
  ({ purpose: VERIFY_PURPOSE, challenge, verifier: verifierId, responder: responderId })

/** True for a challenge or server ID a server will sign as part of a verification proof. */
const isChallengeField = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_CHALLENGE_FIELD

/** The responder's signature over the proof for `challenge` from `verifierId`. */
const answerChallenge = (identity, challenge, verifierId) =>
  signMessage(verificationProof(challenge, verifierId, identity.serverId), identity.secretKey)

/**
 * Why `answer` (the JSON body a peer returned for `challenge`) does not prove that the peer holds
 * `expected.publicKey` under `expected.serverId`, or null when it does.
 */
function verificationAnswerError(answer, { challenge, verifierId, expected }) {
  const { serverId, publicKey, protocol, response } = answer || {}
  if (serverId !== expected.serverId || publicKey !== expected.publicKey) {
    return 'A different server answered at this peer\'s address: its server ID or public key is not the one on record'
  }
  if (protocol !== VERIFY_PROTOCOL) {
    return 'The peer runs an older release whose answer cannot be checked. Verify it again once it is updated'
  }
  if (!verifySignature(verificationProof(challenge, verifierId, expected.serverId), response, expected.publicKey)) {
    return 'The peer did not prove it holds the key on record: the signature on its answer does not match'
  }
  return null
}

module.exports = {
  VERIFY_PROTOCOL,
  VERIFY_PURPOSE,
  generateChallenge,
  verificationProof,
  isChallengeField,
  answerChallenge,
  verificationAnswerError
}
