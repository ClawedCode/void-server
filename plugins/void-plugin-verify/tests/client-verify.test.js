// The Verify page's helpers (client/lib/verify.js): base58, the signed message block and Ed25519 verification.
const test = require('node:test')
const assert = require('node:assert/strict')
const { webcrypto } = require('node:crypto')

const load = () => import('../client/lib/verify.js')

const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg // v6+ exposes .default in CJS
const encodeBase58 = (bytes) => bs58.encode(bytes)

// A fresh keypair per run, so the valid case proves a real signature verifies
const signed = async (message) => {
  const { publicKey, privateKey } = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const raw = new Uint8Array(await webcrypto.subtle.exportKey('raw', publicKey))
  const sig = new Uint8Array(await webcrypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(message)))
  return { publicKey: encodeBase58(raw), signature: encodeBase58(sig), message }
}

test('decodeBase58 round-trips bytes, keeps leading zeros and returns null for characters outside the alphabet', async () => {
  const { decodeBase58 } = await load()
  const bytes = Uint8Array.from([0, 0, 1, 2, 250, 255])
  assert.deepEqual(decodeBase58(encodeBase58(bytes)), bytes)
  assert.deepEqual(decodeBase58(''), new Uint8Array(0))
  assert.deepEqual(decodeBase58('11'), new Uint8Array(2))
  for (const bad of ['0', 'O', 'I', 'l', 'ab+c']) assert.equal(decodeBase58(bad), null, bad)
})

test('verifySignature accepts a real signature and rejects a tampered message or signature', async () => {
  const { verifySignature } = await load()
  const input = await signed('hello void')
  assert.equal((await verifySignature(input)).status, 'valid')
  assert.equal((await verifySignature({ ...input, publicKey: ` ${input.publicKey}\n` })).status, 'valid')

  const tampered = await verifySignature({ ...input, message: 'hello void!' })
  assert.deepEqual([tampered.status, tampered.title], ['invalid', 'Signature Invalid'])
  const other = await signed('hello void')
  assert.equal((await verifySignature({ ...input, signature: other.signature })).status, 'invalid')
})

test('verifySignature turns bad base58, wrong lengths and backend errors into an invalid result, never a throw', async () => {
  const { verifySignature } = await load()
  const input = await signed('msg')
  const check = async (patch, title) => {
    const result = await verifySignature({ ...input, ...patch })
    assert.deepEqual([result.status, result.title], ['invalid', title], JSON.stringify(patch))
  }
  await check({ publicKey: input.publicKey.slice(0, -1) + '0' }, 'Invalid Public Key')
  await check({ signature: 'O' + input.signature.slice(1) }, 'Invalid Signature')
  await check({ publicKey: input.publicKey.slice(0, 20) }, 'Invalid Public Key')
  await check({ signature: input.signature.slice(0, 40) }, 'Invalid Signature')
  await check({ message: '' }, 'Missing Fields')
  await check({ publicKey: '   ' }, 'Missing Fields')

  const throwing = { importKey: async () => { throw new Error('unsupported') }, verify: async () => true }
  const result = await verifySignature(input, throwing)
  assert.deepEqual([result.status, result.title], ['invalid', 'Verification Failed'])
  assert.equal((await verifySignature(input, null)).status, 'invalid')
})

test('parseSignedMessage reads both block formats and rejects incomplete blocks', async () => {
  const { parseSignedMessage } = await load()
  const block = (kind) => [
    `-----BEGIN ${kind}SIGNED MESSAGE-----`, 'line one', 'line two',
    `-----BEGIN ${kind}SIGNATURE-----`, '  KEY  ', 'SIG',
    `-----END ${kind}SIGNED MESSAGE-----`
  ].join('\n')
  const expected = { publicKey: 'KEY', signature: 'SIG', message: 'line one\nline two' }
  assert.deepEqual(parseSignedMessage(block('')), expected)
  assert.deepEqual(parseSignedMessage(block('SOLANA ')), expected)
  assert.equal(parseSignedMessage(block('').replace('SIG\n', '')), null)
  assert.equal(parseSignedMessage('just text'), null)
})
