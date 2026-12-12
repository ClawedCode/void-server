// Token-gated federation routes: a wallet address is public, so the caller must sign a challenge this
// server issued for that wallet. No RPC is reached: a proof is checked before any balance lookup, and the
// accepted-proof case uses a feature name the gate does not know, which is answered without one.
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const tokenGate = require('../../server/services/federation/token-gate-service')

const newWallet = () => {
  const keypair = nacl.sign.keyPair()
  const address = bs58.encode(keypair.publicKey)
  return { address, sign: (message) => bs58.encode(nacl.sign.detached(Buffer.from(message), keypair.secretKey)) }
}

const fakeRes = () => {
  const res = { statusCode: 200, body: undefined }
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => { res.body = body; return res }
  return res
}

const gate = async (feature, headers, body = {}) => {
  const req = { headers, query: {}, body }
  const res = fakeRes()
  let nextCalled = false
  await tokenGate.requireTokens(feature)(req, res, () => { nextCalled = true })
  return { req, res, nextCalled }
}

test('a challenge names the server and the wallet, and its signature proves the wallet once', async () => {
  const wallet = newWallet()
  const { challenge, message, expiresAt } = await tokenGate.createWalletChallenge(wallet.address, 'void-self')
  assert.match(message, /server: void-self/)
  assert.ok(message.includes(`wallet: ${wallet.address}`))
  assert.ok(message.includes(`challenge: ${challenge}`))
  assert.ok(expiresAt > Date.now())

  const signature = wallet.sign(message)
  assert.equal(await tokenGate.verifyWalletProof(wallet.address, challenge, signature), true)
  assert.equal(await tokenGate.verifyWalletProof(wallet.address, challenge, signature), false, 'a challenge is single-use')
})

test('a proof is refused for another wallet, another key, another message or a made-up challenge', async () => {
  const wallet = newWallet()
  const other = newWallet()
  const issue = () => tokenGate.createWalletChallenge(wallet.address, 'void-self')

  const forOther = await issue()
  assert.equal(await tokenGate.verifyWalletProof(other.address, forOther.challenge, other.sign(forOther.message)), false)

  const wrongKey = await issue()
  assert.equal(await tokenGate.verifyWalletProof(wallet.address, wrongKey.challenge, other.sign(wrongKey.message)), false)

  const wrongMessage = await issue()
  assert.equal(await tokenGate.verifyWalletProof(wallet.address, wrongMessage.challenge, wallet.sign(wrongMessage.challenge)), false)

  const madeUp = bs58.encode(nacl.randomBytes(32))
  assert.equal(await tokenGate.verifyWalletProof(wallet.address, madeUp, wallet.sign(madeUp)), false)
})

test('malformed proofs are refused, not thrown', async () => {
  const wallet = newWallet()
  const { challenge, message } = await tokenGate.createWalletChallenge(wallet.address, 'void-self')
  for (const signature of [undefined, null, 42, '', 'not base58!', 'abc', wallet.address]) {
    const fresh = await tokenGate.createWalletChallenge(wallet.address, 'void-self')
    assert.equal(await tokenGate.verifyWalletProof(wallet.address, fresh.challenge, signature), false, String(signature))
  }
  assert.equal(await tokenGate.verifyWalletProof(wallet.address, undefined, wallet.sign(message)), false)
  assert.equal(await tokenGate.verifyWalletProof(undefined, challenge, wallet.sign(message)), false)
})

test('the middleware refuses a wallet address without a valid proof', async () => {
  const wallet = newWallet()
  const none = await gate('federation:read_memories', {})
  assert.equal(none.res.statusCode, 401)
  assert.equal(none.res.body.error, 'Wallet address required')

  const bare = await gate('federation:read_memories', { 'x-wallet-address': wallet.address })
  assert.equal(bare.nextCalled, false)
  assert.equal(bare.res.statusCode, 401)
  assert.equal(bare.res.body.error, 'Wallet ownership proof required')

  const { challenge, message } = await tokenGate.createWalletChallenge(wallet.address, 'void-self')
  const forged = await gate('federation:read_memories', {
    'x-wallet-address': wallet.address,
    'x-wallet-challenge': challenge,
    'x-wallet-signature': newWallet().sign(message)
  })
  assert.equal(forged.nextCalled, false)
  assert.equal(forged.res.statusCode, 401)
  assert.equal(forged.res.body.error, 'Invalid wallet ownership proof')
})

test('a valid proof moves on to the access check, by header or by body', async () => {
  const wallet = newWallet()
  const proof = async () => {
    const { challenge, message } = await tokenGate.createWalletChallenge(wallet.address, 'void-self')
    return { challenge, signature: wallet.sign(message) }
  }

  const byHeader = await proof()
  const headers = { 'x-wallet-address': wallet.address, 'x-wallet-challenge': byHeader.challenge, 'x-wallet-signature': byHeader.signature }
  const first = await gate('federation:not_a_feature', headers)
  assert.equal(first.res.statusCode, 403)
  assert.equal(first.res.body.error, 'Unknown feature')

  const replay = await gate('federation:not_a_feature', headers)
  assert.equal(replay.res.statusCode, 401, 'the same proof cannot be replayed')

  const byBody = await proof()
  const second = await gate('federation:not_a_feature', {}, {
    walletAddress: wallet.address, walletChallenge: byBody.challenge, walletSignature: byBody.signature
  })
  assert.equal(second.res.statusCode, 403)
  assert.equal(second.res.body.error, 'Unknown feature')
})
