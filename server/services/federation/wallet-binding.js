/**
 * Wallet bindings (ADR 0023): which wallets speak for a federation server, signed in both directions.
 *
 * A binding is a JSON document with exactly the fields type ("void-wallet-binding"), v (1), serverId, serverKey
 * (the server's identity public key, base58), wallets (1-8 base58 Ed25519 wallet keys, sorted, unique),
 * createdAt, serverSig and walletSigs ({ [wallet]: signature }). Its digest is the SHA-256 hex of the canonical
 * bytes (RFC 8785, as records) of the fields before serverSig. The server's identity key signs
 * "void-wallet-binding:v1:server:<digest>" (the federation signature: the message as JSON), and each wallet signs
 * "void-wallet-binding:v1:wallet:<digest>" (UTF-8, as records). The digest names the server and every wallet, so a
 * wallet is bound only when both sides signed: a server cannot claim a wallet that did not sign, and a wallet
 * cannot attach itself to a server that did not list it. The two prefixes differ from each other and from those
 * of records and plugin statements, so no signature can be carried from one to another.
 *
 * Verification is against the server key on record for the peer (verified by the federation challenge), so a
 * binding served by one peer can never bind wallets to another. Pure functions: no files, no network, no keys.
 */
const crypto = require('crypto');
const { serverIdFromPublicKey, verifySignature } = require('@clawedcode/federation-bootstrap');
const { canonicalBytes, isPlainObject, isIsoUtc, publicKeyBytes, isSmallOrder, signedBy } = require('./records/record-format');

const TYPE = 'void-wallet-binding';
const MAX_WALLETS = 8;
const MAX_BINDING_BYTES = 8192;
const CORE_FIELDS = ['type', 'v', 'serverId', 'serverKey', 'wallets', 'createdAt'];
const FIELDS = [...CORE_FIELDS, 'serverSig', 'walletSigs'];

const sameKeys = (obj, keys) => Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const digestOf = (binding) => crypto.createHash('sha256')
  .update(canonicalBytes(Object.fromEntries(CORE_FIELDS.map(f => [f, binding[f]]))))
  .digest('hex');
const serverMessage = (digest) => `void-wallet-binding:v1:server:${digest}`;
const walletMessage = (digest) => `void-wallet-binding:v1:wallet:${digest}`;

const isWalletKey = (key) => {
  const bytes = publicKeyBytes(key);
  return Boolean(bytes) && !isSmallOrder(bytes);
};

// The first problem with a binding's fields (not its signatures), or null
const shapeProblem = (b) => {
  if (!isPlainObject(b) || !sameKeys(b, FIELDS)) return `a binding must have exactly the fields ${FIELDS.join(', ')}`;
  if (b.type !== TYPE) return `type must be "${TYPE}"`;
  if (b.v !== 1) return 'v must be 1';
  if (typeof b.serverKey !== 'string' || !publicKeyBytes(b.serverKey)) return 'serverKey must be a base58 Ed25519 public key';
  if (b.serverId !== serverIdFromPublicKey(b.serverKey)) return 'serverId must be the id the server key gives';
  const { wallets } = b;
  if (!Array.isArray(wallets) || wallets.length < 1 || wallets.length > MAX_WALLETS) return `wallets must list 1 to ${MAX_WALLETS} keys`;
  if (!wallets.every(isWalletKey)) return 'wallets must be base58 Ed25519 public keys';
  if (wallets.some((w, i) => i > 0 && !(wallets[i - 1] < w))) return 'wallets must be sorted and have no duplicates';
  if (!isIsoUtc(b.createdAt)) return 'createdAt must be an ISO 8601 UTC string of the form YYYY-MM-DDTHH:mm:ss.sssZ';
  if (typeof b.serverSig !== 'string') return 'serverSig must be a base58 signature';
  if (!isPlainObject(b.walletSigs) || Object.keys(b.walletSigs).some(w => !wallets.includes(w) || typeof b.walletSigs[w] !== 'string')) {
    return 'walletSigs must map listed wallets to signatures';
  }
  return null;
};

/**
 * Check a binding a peer served against the peer as this server knows it ({ serverId, publicKey }). Resolves
 * { ok: true, wallets: [bound], createdAt } with the wallets whose own signature is valid (the rest of the list
 * is not bound), or { ok: false, error }.
 */
const verifyBinding = (binding, peer) => {
  if (Buffer.byteLength(JSON.stringify(binding ?? null)) > MAX_BINDING_BYTES) return { ok: false, error: `A binding is at most ${MAX_BINDING_BYTES} bytes` };
  const problem = shapeProblem(binding);
  if (problem) return { ok: false, error: `Invalid binding: ${problem}` };
  if (binding.serverId !== peer?.serverId || binding.serverKey !== peer?.publicKey) {
    return { ok: false, error: 'The binding is not signed by this peer\'s server key' };
  }
  const digest = digestOf(binding);
  if (!verifySignature(serverMessage(digest), binding.serverSig, binding.serverKey)) return { ok: false, error: 'Invalid server signature' };
  const wallets = binding.wallets.filter(w => typeof binding.walletSigs[w] === 'string' && signedBy(w, walletMessage(digest), binding.walletSigs[w]));
  return { ok: true, wallets, createdAt: binding.createdAt };
};

/**
 * Build this server's binding of `wallets`: signServer(message) signs as the server identity, signWallet(wallet,
 * message) as a wallet. A wallet that cannot sign is left out. Resolves the binding, or null with no wallet.
 */
const buildBinding = ({ serverId, serverKey, wallets, createdAt, signServer, signWallet }) => {
  const listed = [...new Set(wallets)].filter(isWalletKey).sort().slice(0, MAX_WALLETS);
  const core = { type: TYPE, v: 1, serverId, serverKey, wallets: listed, createdAt };
  const digest = digestOf(core);
  const walletSigs = {};
  for (const wallet of listed) {
    const sig = signWallet(wallet, walletMessage(digest));
    if (sig) walletSigs[wallet] = sig;
  }
  const signed = listed.filter(w => walletSigs[w]);
  if (!signed.length) return null;
  if (signed.length !== listed.length) return buildBinding({ serverId, serverKey, wallets: signed, createdAt, signServer, signWallet });
  return { ...core, serverSig: signServer(serverMessage(digest)), walletSigs };
};

module.exports = { TYPE, MAX_WALLETS, verifyBinding, buildBinding, serverMessage, walletMessage, digestOf };
