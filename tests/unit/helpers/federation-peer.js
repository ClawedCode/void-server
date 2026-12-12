// What another void-server puts on the wire, built with the functions the exporting side uses: the
// identity proof of a relayed message and signed memory and audio exports, and the server itself. Require it after the test
// has set VOID_DATA_DIR (it loads the sync services).
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { FederationService } = require('../../../server/services/federation/federation-service')
const { signRequest, RELAY_METHOD } = require('../../../server/services/federation/peer-trust')
const { isHash } = require('../../../server/services/federation/export-integrity')
const { generateContentHash, memoryDigest } = require('../../../server/services/federation/memory-sync-service')
const { contentHashOfCode, trackDigest } = require('../../../server/services/federation/audio-sync-service')

// Another server: its own keypair, signing and encrypting as a real peer does
const remoteServer = (serverId) => {
  const keys = nacl.sign.keyPair()
  const remote = new FederationService()
  remote.identity = { serverId, publicKey: bs58.encode(keys.publicKey), secretKey: bs58.encode(keys.secretKey) }
  return remote
}

// A wallet a server signs its exported items with
const newWallet = () => {
  const keys = nacl.sign.keyPair()
  return {
    publicKey: bs58.encode(keys.publicKey),
    sign: (message) => bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf-8'), keys.secretKey))
  }
}

// The proof `remote` (a remoteServer) puts in the payload of a relayed message of `type` for the server `audience`
const relayProof = (remote, audience, type) => {
  const { proof, nonce, timestamp } = signRequest(remote, { audience, method: RELAY_METHOD, path: type })
  return { requesterProof: proof, requesterNonce: nonce, requesterTimestamp: timestamp }
}

// `item` with both wallet signatures: over its content hash (older releases) and over its digest
const signItem = (wallet, item, digest) => ({
  ...item,
  federation: {
    ...item.federation,
    signature: wallet.sign(item.federation.contentHash),
    contentSignature: wallet.sign(`void-federation-item:${digest}`),
    signer: wallet.publicKey
  }
})

const KINDS = {
  memory: { list: 'memories', digest: memoryDigest },
  audio: { list: 'tracks', digest: trackDigest }
}

// A signed export of `items` from `remote`, as exportMemories and exportTracks build it. Items that
// are not well formed (a test's hostile ones) travel along but are not listed in the manifest.
const signedExport = (kind, remote, items, { wallet, manifest: overrides } = {}) => {
  const { list, digest } = KINDS[kind]
  const sourceServerId = remote.identity.serverId
  const listed = items.filter(item => item && typeof item === 'object' && isHash(item.federation?.contentHash))
  const manifest = {
    version: '1.1',
    ...(kind === 'audio' && { type: 'audio' }),
    sourceServerId,
    signingWallet: wallet?.publicKey || null,
    exportedAt: new Date().toISOString(),
    count: items.length,
    contentHashes: listed.map(item => item.federation.contentHash),
    itemHashes: listed.map(item => digest(item, sourceServerId)),
    ...overrides
  }
  return { manifest, signature: remote.sign(manifest), [list]: items }
}

module.exports = { remoteServer, newWallet, relayProof, signItem, signedExport, generateContentHash, memoryDigest, contentHashOfCode, trackDigest }
