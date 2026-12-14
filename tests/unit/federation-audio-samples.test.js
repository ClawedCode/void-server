// Sample files that travel with shared Strudel tracks (server/services/federation/audio-sample-share.js):
// the export's signed manifest lists each file a track uses by hash, a peer fetches the ones it lacks from
// GET /api/federation/audio/samples/:sha256, and on arrival each is checked like an upload, kept under a
// content name that never takes one of the owner's, and the peer track's code is rewritten to it. The
// track still waits for review. Runs on the shared services; fetches are stand-ins, no peer is contacted.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
const DATA = tmpDir('audio-samples-share-')
process.env.VOID_DATA_DIR = DATA

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { remoteServer, newWallet, signItem, signedExport, contentHashOfCode, trackDigest } = require('./helpers/federation-peer')

const LIBRARY = path.join(DATA, 'audio', 'library')
const SAMPLES = path.join(DATA, 'audio', 'samples')
const writeIndex = (tracks) => fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({ version: 2, moods: {}, tracks }))
fs.mkdirSync(LIBRARY, { recursive: true })
writeIndex([])

const federationModule = require('../../server/services/federation/federation-service')
const { getPeerService } = require('../../server/services/federation/peer-service')
const audioSyncService = require('../../server/services/federation/audio-sync-service')
const { contentName, rewriteSampleRefs } = require('../../server/services/federation/audio-sample-share')
const library = require('../../server/services/audio-library-service')
const { encodeWav } = require('../../server/lib/audio/wav')
const federationRoutes = require('../../server/routes/federation')

const federation = federationModule.getFederationService()
federationModule.stop()
Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })
require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const wav = (seed) => encodeWav({ sampleRate: 8000, samples: Float32Array.from({ length: 400 }, (_, i) => Math.sin(i / seed) * 0.5) })
const KICK = wav(3)
const OWNER_KICK = wav(5)
const HAT = wav(7)

const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  federation.peers.clear()
  fs.rmSync(LIBRARY, { recursive: true, force: true })
  fs.mkdirSync(LIBRARY, { recursive: true })
  writeIndex([])
  fs.rmSync(SAMPLES, { recursive: true, force: true })
  fs.rmSync(path.join(DATA, 'audio', 'sync-state.json'), { force: true })
}

const known = (remote) => {
  const { serverId, publicKey } = remote.identity
  federation.addPeer({ serverId, publicKey, capabilities: ['audio'] }, `https://${serverId}.example`)
  federation.setTrustLevel(serverId, 'verified')
  return remote
}

const wallet = newWallet()
const CODE = "setcps(1)\nsamples({ kick: 'samples/kick.wav', hat: 'samples/hat.wav' })\n$: s(\"kick hat\")\n"

const strudelTrack = (id, code = CODE) => {
  const track = {
    id,
    engine: 'strudel',
    mood: 'ambient',
    fingerprint: null,
    audioCode: code,
    generatedAt: '2026-02-02T00:00:00.000Z',
    source: 'manual',
    federation: { sourceServerId: 'void-remote01', contentHash: contentHashOfCode('ambient', code, 'strudel'), exportedAt: new Date().toISOString(), version: '1.0' }
  }
  return signItem(wallet, track, trackDigest(track, 'void-remote01'))
}
const ref = (track, name, bytes) => ({ track, name, sha256: sha256(bytes), size: bytes.length })
const exportWith = (remote, tracks, samples) => signedExport('audio', remote, tracks, { wallet, manifest: { samples } })

// A peer that answers sample fetches from `files` (by hash), counting them
const peerFiles = (...files) => {
  const byHash = new Map(files.map(bytes => [sha256(bytes), bytes]))
  const calls = []
  const fetchSample = async (hash) => { calls.push(hash); return byHash.has(hash) ? { bytes: byHash.get(hash) } : { error: 'HTTP 404' } }
  return { fetchSample, calls }
}

const storedPeerTrack = async () => {
  const [entry] = (await library.getAllTracks()).filter(t => t.source === 'federation')
  return library.getTrackById(entry.id)
}

const writeLocalTrack = (id, code, extra = {}) => {
  const meta = { id, engine: 'strudel', mood: 'ambient', source: 'manual', generatedAt: '2026-03-01T00:00:00.000Z', ...extra }
  const index = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'index.json'), 'utf8'))
  writeIndex([...index.tracks, meta])
  fs.writeFileSync(path.join(LIBRARY, `${id}.json`), JSON.stringify(meta))
  fs.writeFileSync(path.join(LIBRARY, `${id}.js`), code)
}

test('the export lists, by hash, the sample files its Strudel tracks use and this server has', async (t) => {
  fresh(t)
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), KICK)
  fs.writeFileSync(path.join(SAMPLES, 'notes.wav'), 'not audio')
  writeLocalTrack('strudel-a', "samples({ k: 'samples/kick.wav', m: 'samples/missing.wav', n: 'samples/notes.wav' })\n$: s(\"k\")")
  writeLocalTrack('strudel-b', "samples({ k: 'samples/kick.wav' })\n$: s(\"k\")")
  writeLocalTrack('tone-a', "const p = new Tone.Player('samples/kick.wav').toDestination()", { engine: 'tone' })
  const exported = await audioSyncService.exportTracks({})
  assert.deepEqual(exported.manifest.samples, [ref('strudel-a', 'kick.wav', KICK), ref('strudel-b', 'kick.wav', KICK)])
  // The list is part of what the server signed
  assert.equal(federation.verify(exported.manifest, exported.signature, federation.identity.publicKey), true)

  // Without sample files the manifest is as before
  fs.rmSync(SAMPLES, { recursive: true })
  assert.equal('samples' in (await audioSyncService.exportTracks({})).manifest, false)
})

test('GET /audio/samples/:sha256 serves only files an exportable track uses', async (t) => {
  fresh(t)
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), KICK)
  fs.writeFileSync(path.join(SAMPLES, 'hat.wav'), HAT)
  fs.writeFileSync(path.join(SAMPLES, 'private.wav'), OWNER_KICK)
  writeLocalTrack('strudel-a', "samples({ k: 'samples/kick.wav' })\n$: s(\"k\")")
  // A peer track waiting for review is not exported, and neither are its files
  writeLocalTrack('fed_pending', "samples({ h: 'samples/hat.wav' })\n$: s(\"h\")", { source: 'federation', review: { status: 'pending' } })

  const app = express()
  app.use('/api/federation', federationRoutes)
  const { url } = await listen(app, t)
  const get = (hash) => fetch(`${url}/api/federation/audio/samples/${hash}`)
  const served = await get(sha256(KICK))
  assert.equal(served.status, 200)
  assert.equal(served.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), KICK)
  for (const hash of [sha256(HAT), sha256(OWNER_KICK), sha256(Buffer.from('x')), 'not-a-hash']) {
    assert.equal((await get(hash)).status, 404, hash)
  }
})

test('an imported track brings its files: kept under content names, the code rewritten, still waiting for review', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  // The owner has a kick.wav of their own: it is neither replaced nor used by the peer's track
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), OWNER_KICK)
  const track = strudelTrack('pattern-1')
  const peer = peerFiles(KICK, HAT)
  const result = await audioSyncService.importTracks(exportWith(remote, [track], [ref('pattern-1', 'kick.wav', KICK), ref('pattern-1', 'hat.wav', HAT)]), { fetchSample: peer.fetchSample })
  assert.deepEqual([result.imported, result.errors], [1, []])

  const kickName = contentName('kick.wav', sha256(KICK))
  const hatName = contentName('hat.wav', sha256(HAT))
  assert.match(kickName, /^kick-[0-9a-f]{12}\.wav$/)
  assert.deepEqual(fs.readFileSync(path.join(SAMPLES, 'kick.wav')), OWNER_KICK)
  assert.deepEqual(fs.readFileSync(path.join(SAMPLES, kickName)), KICK)
  assert.deepEqual(fs.readFileSync(path.join(SAMPLES, hatName)), HAT)

  const stored = await storedPeerTrack()
  assert.equal(library.needsReview(stored), true)
  assert.equal(stored.audioCode, CODE.replace("'samples/kick.wav'", `'samples/${kickName}'`).replace("'samples/hat.wav'", `'samples/${hatName}'`))
  assert.deepEqual(stored.provenance.samples, [
    { name: 'kick.wav', sha256: sha256(KICK), size: KICK.length, storedAs: kickName, error: null },
    { name: 'hat.wav', sha256: sha256(HAT), size: HAT.length, storedAs: hatName, error: null }
  ])
  assert.equal(stored.codeOrigin, 'peer')

  // Another peer track with the same files fetches nothing: the bytes are known by their hash
  const again = peerFiles(KICK, HAT)
  const second = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('pattern-2', `${CODE}// two\n`)], [ref('pattern-2', 'kick.wav', KICK)]), { fetchSample: again.fetchSample })
  assert.equal(second.imported, 1)
  assert.deepEqual(again.calls, [])
})

test('a file the owner has under the same name with the same bytes is used as it is', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), KICK)
  const code = "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")"
  const peer = peerFiles(KICK)
  const result = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('same', code)], [ref('same', 'kick.wav', KICK)]), { fetchSample: peer.fetchSample })
  assert.equal(result.imported, 1)
  assert.deepEqual(peer.calls, [])
  const stored = await storedPeerTrack()
  assert.equal(stored.audioCode, code)
  assert.equal(stored.provenance.samples[0].storedAs, 'kick.wav')
  assert.deepEqual(fs.readdirSync(SAMPLES), ['kick.wav'])
})

test('a file that does not arrive, or is not what the manifest lists, is refused; the track still points away from the owner\'s file', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), OWNER_KICK)
  // kick: the peer answers other bytes; hat: the peer does not answer; both: never stored
  const liar = { fetchSample: async () => ({ bytes: OWNER_KICK }) }
  const refs = [ref('p', 'kick.wav', KICK), { ...ref('p', 'hat.wav', HAT), sha256: sha256(Buffer.from('other')) }]
  const result = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('p')], refs), liar)
  assert.equal(result.imported, 1)
  const stored = await storedPeerTrack()
  assert.deepEqual(stored.provenance.samples.map(s => [s.name, s.storedAs, s.error]), [
    ['kick.wav', null, 'The file received is not the one the signed manifest lists'],
    ['hat.wav', null, 'The file received is not the one the signed manifest lists']
  ])
  assert.deepEqual(fs.readdirSync(SAMPLES), ['kick.wav'])
  // The code names the peer's files, so the track fails its checks instead of playing the owner's kick
  assert.match(stored.audioCode, new RegExp(`'samples/${contentName('kick.wav', sha256(KICK))}'`))
  assert.doesNotMatch(stored.audioCode, /'samples\/kick\.wav'/)

  // Bytes that hash right but are not audio are refused like an upload
  fresh(t)
  known(remote)
  const text = Buffer.from('<html>not audio</html>')
  const textCode = "samples({ x: 'samples/x.wav' })\n$: s(\"x\")"
  const notAudio = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('t', textCode)], [ref('t', 'x.wav', text)]), peerFiles(text))
  assert.equal(notAudio.imported, 1)
  assert.match((await storedPeerTrack()).provenance.samples[0].error, /Not an audio file/)
  assert.equal(fs.existsSync(SAMPLES) ? fs.readdirSync(SAMPLES).length : 0, 0)
})

test('the manifest cannot place other files: only names the code uses, well formed, within the caps', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const code = "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")"
  const peer = peerFiles(KICK, HAT)
  const refs = [
    ref('q', 'hat.wav', HAT), // not in the code
    { ...ref('q', '../escape.wav', KICK) },
    { ...ref('q', 'kick.wav', KICK), size: 999999999 },
    ref('other-track', 'kick.wav', KICK)
  ]
  const result = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('q', code)], refs), peer)
  assert.equal(result.imported, 1)
  assert.deepEqual(peer.calls, [])
  const stored = await storedPeerTrack()
  assert.equal(stored.audioCode, code)
  assert.equal(stored.provenance.samples, undefined)
  assert.equal(fs.existsSync(SAMPLES), false)
})

test('a dry run fetches nothing; without an address the files are reported missing', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const peer = peerFiles(KICK)
  const exported = exportWith(remote, [strudelTrack('d')], [ref('d', 'kick.wav', KICK)])
  const dry = await audioSyncService.importTracks(exported, { ...peer, dryRun: true })
  assert.equal(dry.imported, 1)
  assert.deepEqual(peer.calls, [])

  // The default fetcher: a peer without an endpoint (relay only) has no address to fetch from
  federation.getPeer('void-remote01').endpoint = null
  const result = await audioSyncService.importTracks(exported)
  assert.equal(result.imported, 1)
  assert.match((await storedPeerTrack()).provenance.samples[0].error, /no address to fetch sample files from/)
})

test('rewriting touches only quoted sample references', () => {
  const code = "samples({ a: 'samples/kick.wav', b: \"samples/kick.wav\" }) // samples/kick.wav\n$: s('samples/kick.wavx')"
  assert.equal(rewriteSampleRefs(code, { 'kick.wav': 'kick-0123456789ab.wav' }),
    "samples({ a: 'samples/kick-0123456789ab.wav', b: \"samples/kick-0123456789ab.wav\" }) // samples/kick.wav\n$: s('samples/kick.wavx')")
  assert.equal(contentName(`${'a'.repeat(123)}.wav`, 'f'.repeat(64)).length, 127)
})
