// Pure helpers for the Verify page (unit-tested in tests/client-verify.test.js).

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58 (Bitcoin alphabet) to bytes; null when the string holds a character outside the alphabet. */
export const decodeBase58 = (str) => {
  let leadingZeros = 0;
  while (leadingZeros < str.length && str[leadingZeros] === '1') leadingZeros++;

  let num = 0n;
  for (const char of str) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) return null;
    num = num * 58n + BigInt(index);
  }

  let hex = num === 0n ? '' : num.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const result = new Uint8Array(leadingZeros + hex.length / 2);
  for (let i = 0; i < hex.length / 2; i++) {
    result[leadingZeros + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return result;
};

const FORMATS = [
  { beginMsg: '-----BEGIN SIGNED MESSAGE-----', beginSig: '-----BEGIN SIGNATURE-----', endMsg: '-----END SIGNED MESSAGE-----' },
  { beginMsg: '-----BEGIN SOLANA SIGNED MESSAGE-----', beginSig: '-----BEGIN SOLANA SIGNATURE-----', endMsg: '-----END SOLANA SIGNED MESSAGE-----' },
];

/** { publicKey, signature, message } from a PEM-style signed message block, or null. */
export const parseSignedMessage = (text) => {
  for (const { beginMsg, beginSig, endMsg } of FORMATS) {
    if (text.includes(beginMsg) && text.includes(beginSig) && text.includes(endMsg)) {
      const message = text.slice(text.indexOf(beginMsg) + beginMsg.length, text.indexOf(beginSig)).trim();
      const sigLines = text.slice(text.indexOf(beginSig) + beginSig.length, text.indexOf(endMsg))
        .split('\n').map(l => l.trim()).filter(Boolean);
      if (sigLines.length >= 2) return { publicKey: sigLines[0], signature: sigLines[1], message };
    }
  }
  return null;
};

const invalid = (title, description) => ({ status: 'invalid', title, description });

/**
 * Verifies an Ed25519 signature over `message` (base58 public key and signature). Never throws:
 * every failure, including a key the crypto backend rejects, is an 'invalid' result.
 * Resolves to { status: 'valid' | 'invalid', title, description }.
 */
export const verifySignature = async ({ publicKey, message, signature }, subtle = globalThis.crypto?.subtle) => {
  const pk = publicKey.trim();
  const sig = signature.trim();
  if (!pk || !message || !sig) return invalid('Missing Fields', 'Please fill in all fields.');

  const publicKeyBytes = decodeBase58(pk);
  if (!publicKeyBytes) return invalid('Invalid Public Key', 'Public key is not valid base58.');
  if (publicKeyBytes.length !== 32) return invalid('Invalid Public Key', 'Public key must be 32 bytes.');
  const signatureBytes = decodeBase58(sig);
  if (!signatureBytes) return invalid('Invalid Signature', 'Signature is not valid base58.');
  if (signatureBytes.length !== 64) return invalid('Invalid Signature', 'Signature must be 64 bytes.');
  if (!subtle) return invalid('Verification Unavailable', 'This browser cannot verify Ed25519 signatures.');

  const valid = await Promise.resolve()
    .then(() => subtle.importKey('raw', publicKeyBytes, { name: 'Ed25519' }, false, ['verify']))
    .then(key => subtle.verify('Ed25519', key, signatureBytes, new TextEncoder().encode(message)))
    .catch(() => null);

  if (valid === true) {
    return { status: 'valid', title: 'Signature Valid', description: 'This message was signed by the owner of the specified public key.' };
  }
  if (valid === null) return invalid('Verification Failed', 'The public key or signature could not be checked.');
  return invalid('Signature Invalid', 'The signature does not match the message and public key combination.');
};
