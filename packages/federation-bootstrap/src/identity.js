// Server identity: an Ed25519 key pair (base58), the server ID derived from the public key, and the
// signatures every federation message carries. A signature is Ed25519 over the UTF-8 bytes of
// JSON.stringify(message), so both sides must build the message with the same key order.
'use strict'

const crypto = require('crypto')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const { readJsonFile, writeJsonFile } = require('./json-file')

const bs58 = bs58Pkg.default || bs58Pkg // bs58 v6 exposes .default in CommonJS

const SERVER_ID_PREFIX = 'void-'

/** The short server ID of a public key: `void-` and the first 8 hex digits of SHA-256(publicKey text). */
const serverIdFromPublicKey = (publicKey) =>
  `${SERVER_ID_PREFIX}${crypto.createHash('sha256').update(publicKey).digest('hex').slice(0, 8)}`

/** A new identity: { publicKey, secretKey (both base58), createdAt, serverId } */
function generateIdentity() {
  const keypair = nacl.sign.keyPair()
  const publicKey = bs58.encode(keypair.publicKey)
  return {
    publicKey,
    secretKey: bs58.encode(keypair.secretKey),
    createdAt: new Date().toISOString(),
    serverId: serverIdFromPublicKey(publicKey)
  }
}

/**
 * The identity stored in `file` (identity.json), or a new one written there owner-only (it holds the
 * signing key). Returns { identity, created }.
 */
function loadOrCreateIdentity(file) {
  const stored = readJsonFile(file)
  if (stored) return { identity: stored, created: false }
  const identity = generateIdentity()
  writeJsonFile(file, identity, { mode: 0o600 })
  return { identity, created: true }
}

/** Write an identity back (a changed display name, say), owner-only. */
const saveIdentity = (file, identity) => writeJsonFile(file, identity, { mode: 0o600 })

/** Base58 signature of `message` (anything JSON.stringify accepts) with a base58 secret key. */
function signMessage(message, secretKeyBase58) {
  const signature = nacl.sign.detached(Buffer.from(JSON.stringify(message)), bs58.decode(secretKeyBase58))
  return bs58.encode(signature)
}

// A base58 value of exactly `length` bytes, or null. Signatures and keys arrive from other servers.
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{1,128}$/
function decodeBase58(value, length) {
  if (typeof value !== 'string' || !BASE58.test(value)) return null
  const bytes = bs58.decode(value)
  return bytes.length === length ? bytes : null
}

/**
 * True when `signatureBase58` is the holder of `publicKeyBase58` signing `message`. False, never a
 * throw, for a signature or key that is not base58 of the right size.
 */
function verifySignature(message, signatureBase58, publicKeyBase58) {
  const signature = decodeBase58(signatureBase58, nacl.sign.signatureLength)
  const publicKey = decodeBase58(publicKeyBase58, nacl.sign.publicKeyLength)
  if (!signature || !publicKey) return false
  return nacl.sign.detached.verify(Buffer.from(JSON.stringify(message)), signature, publicKey)
}

module.exports = {
  SERVER_ID_PREFIX,
  bs58,
  serverIdFromPublicKey,
  generateIdentity,
  loadOrCreateIdentity,
  saveIdentity,
  signMessage,
  verifySignature,
  decodeBase58
}
