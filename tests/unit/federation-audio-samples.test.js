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
process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = 'true'
const DATA = tmpDir('audio-samples-share-')
process.env.VOID_DATA_DIR = DATA

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
require('../../server/lib/async-routes')
const { createErrorHandler } = require('../../server/middleware/error-handler')
const { peerId, remoteServer, newWallet, signItem, signedExport, contentHashOfCode, trackDigest } = require('./helpers/federation-peer')

const LIBRARY = path.join(DATA, 'audio', 'library')
const SAMPLES = path.join(DATA, 'audio', 'samples')
const writeIndex = (tracks) => fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({ version: 2, moods: {}, tracks }))
fs.mkdirSync(LIBRARY, { recursive: true })
writeIndex([])

const federationModule = require('../../server/services/federation/federation-service')
const { getPeerService } = require('../../server/services/federation/peer-service')
const audioSyncService = require('../../server/services/federation/audio-sync-service')
const { contentName, rewriteSampleRefs, receiveSamples, importBudget, inlineSampleFiles } = require('../../server/services/federation/audio-sample-share')
const { createAudioSamples } = require('../../server/services/audio-samples-service')
const library = require('../../server/services/audio-library-service')
const { encodeWav } = require('../../server/lib/audio/wav')
const { sampleNamesIn } = require('../../server/lib/audio-render/strudel/validate')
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
    federation: { sourceServerId: peerId('void-remote01'), contentHash: contentHashOfCode('ambient', code, 'strudel'), exportedAt: new Date().toISOString(), version: '1.0' }
  }
  return signItem(wallet, track, trackDigest(track, peerId('void-remote01')))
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
  const second = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('pattern-2', `${CODE}// two\n`)], [ref('pattern-2', 'kick.wav', KICK), ref('pattern-2', 'hat.wav', HAT)]), { fetchSample: again.fetchSample })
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
    ref('other-track', 'kick.wav', KICK),
    ref('q', 'kick.wav', KICK)
  ]
  const result = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('q', code)], refs), peer)
  assert.deepEqual([result.imported, result.errors], [1, []])
  assert.deepEqual(peer.calls, [sha256(KICK)])
  assert.deepEqual(fs.readdirSync(SAMPLES), [contentName('kick.wav', sha256(KICK))])
})

test('a track naming a file the manifest does not list for it is refused, so it can never play the owner\'s', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), OWNER_KICK)
  const code = "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")"
  const cases = {
    'no samples list at all': undefined,
    'an entry past the size cap': [{ ...ref('q', 'kick.wav', KICK), size: 999999999 }],
    'an entry for another track': [ref('other-track', 'kick.wav', KICK)]
  }
  for (const [label, refs] of Object.entries(cases)) {
    const peer = peerFiles(KICK)
    const exported = signedExport('audio', remote, [strudelTrack('q', code)], { wallet, manifest: refs ? { samples: refs } : {} })
    const result = await audioSyncService.importTracks(exported, peer)
    assert.equal(result.imported, 0, label)
    assert.match(result.errors[0].error, /Names sample files the export does not list: kick\.wav/, label)
    assert.deepEqual(peer.calls, [], label)
  }
  assert.deepEqual(fs.readdirSync(SAMPLES), ['kick.wav'])
})

test('an escaped reference is rewritten where the renderer reads it, and refused when unlisted', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), OWNER_KICK)
  // JavaScript reads 'samples/ki\ck.wav' as samples/kick.wav; so do the checks and the renderer
  const code = "samples({ kick: 'samples/ki\\ck.wav', k2: `samples/kick.wav` })\n$: s(\"kick k2\")"
  const peer = peerFiles(KICK)
  const result = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('esc', code)], [ref('esc', 'kick.wav', KICK)]), peer)
  assert.deepEqual([result.imported, result.errors], [1, []])
  const kickName = contentName('kick.wav', sha256(KICK))
  const stored = await storedPeerTrack()
  assert.equal(stored.audioCode, `samples({ kick: 'samples/${kickName}', k2: \`samples/${kickName}\` })\n$: s("kick k2")`)
  assert.deepEqual([...sampleNamesIn(stored.audioCode)], [kickName])

  fresh(t)
  known(remote)
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), OWNER_KICK)
  const unlisted = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('esc', code)], [ref('esc', 'hat.wav', HAT)]), peerFiles(HAT))
  assert.equal(unlisted.imported, 0)
  assert.match(unlisted.errors[0].error, /does not list: kick\.wav/)
})

test('an approved peer track shares only the files it brought, never other files of the owner\'s', async (t) => {
  fresh(t)
  fs.mkdirSync(SAMPLES, { recursive: true })
  const kickName = contentName('kick.wav', sha256(KICK))
  fs.writeFileSync(path.join(SAMPLES, kickName), KICK)
  fs.writeFileSync(path.join(SAMPLES, 'private.wav'), OWNER_KICK)
  fs.writeFileSync(path.join(SAMPLES, 'hat.wav'), HAT)
  // Its code names the owner's private.wav (edited after approval, say): that file is not the track's to share
  writeLocalTrack('fed_ok', `samples({ k: 'samples/${kickName}', p: 'samples/private.wav' })\n$: s("k p")`, {
    source: 'federation',
    review: { status: 'approved' },
    provenance: { sourceServerId: peerId('void-remote01'), samples: [{ name: 'kick.wav', sha256: sha256(KICK), size: KICK.length, storedAs: kickName, error: null }] }
  })
  // One whose recorded file was replaced since by other bytes shares nothing
  writeLocalTrack('fed_swapped', "samples({ h: 'samples/hat.wav' })\n$: s(\"h\")", {
    source: 'federation',
    review: { status: 'approved' },
    provenance: { sourceServerId: peerId('void-remote01'), samples: [{ name: 'hat.wav', sha256: sha256(KICK), size: KICK.length, storedAs: 'hat.wav', error: null }] }
  })
  const exported = await audioSyncService.exportTracks({})
  assert.deepEqual(exported.manifest.samples, [{ track: 'fed_ok', name: kickName, sha256: sha256(KICK), size: KICK.length }])

  const app = express()
  app.use('/api/federation', federationRoutes)
  const { url } = await listen(app, t)
  const get = (hash) => fetch(`${url}/api/federation/audio/samples/${hash}`)
  assert.equal((await get(sha256(KICK))).status, 200)
  assert.equal((await get(sha256(OWNER_KICK))).status, 404)
  assert.equal((await get(sha256(HAT))).status, 404)
})

test('looking a hash up reads no file twice: hashes are kept by size and mtime', async (t) => {
  fresh(t)
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), KICK)
  writeLocalTrack('strudel-a', "samples({ k: 'samples/kick.wav' })\n$: s(\"k\")")
  assert.equal((await audioSyncService.exportableSample(sha256(KICK))).name, 'kick.wav')
  const reads = []
  const readFile = fs.promises.readFile
  t.mock.method(fs.promises, 'readFile', (file, ...rest) => { reads.push(String(file)); return readFile(file, ...rest) })
  assert.equal(await audioSyncService.exportableSample('0'.repeat(64)), null)
  assert.deepEqual(reads.filter(f => f.startsWith(SAMPLES)), [])
  // A changed file is hashed again
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), HAT)
  assert.equal((await audioSyncService.exportableSample(sha256(HAT))).name, 'kick.wav')
  assert.equal(await audioSyncService.exportableSample(sha256(KICK)), null)
})

test('one peer\'s tracks waiting for review hold at most a quota of sample data', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  // Pending tracks from this peer already hold nearly the quota
  writeLocalTrack('fed_big', "$: s('bd')", {
    source: 'federation',
    review: { status: 'pending' },
    provenance: { sourceServerId: peerId('void-remote01'), samples: [{ name: 'big.wav', sha256: 'a'.repeat(64), size: 256 * 1024 * 1024 - 10, storedAs: `big-${'a'.repeat(12)}.wav` }] }
  })
  const code = "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")"
  const peer = peerFiles(KICK)
  const result = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('over', code)], [ref('over', 'kick.wav', KICK)]), peer)
  assert.equal(result.imported, 1)
  assert.deepEqual(peer.calls, [])
  const stored = (await library.getAllTracks()).find(tr => tr.id !== 'fed_big')
  assert.match(stored.provenance.samples[0].error, /as much sample data as one peer may/)
})

test('fetching stops at the import\'s deadline, and each fetch is given what is left of it', async (t) => {
  const dir = tmpDir('audio-samples-deadline-')
  const samples = createAudioSamples({ dir, tracks: async () => [], trackCode: async () => '' })
  const code = "samples({ kick: 'samples/kick.wav', hat: 'samples/hat.wav' })"
  const timeouts = []
  const fetchBytes = async (hash, { timeout }) => {
    timeouts.push(timeout)
    budget.deadline = Date.now() - 1 // the first fetch spends the rest
    return { bytes: KICK }
  }
  const budget = importBudget()
  const out = await receiveSamples(code, [{ name: 'kick.wav', sha256: sha256(KICK), size: KICK.length }, { name: 'hat.wav', sha256: sha256(HAT), size: HAT.length }], { fetchBytes, budget, samples })
  assert.equal(timeouts.length, 1)
  assert.ok(timeouts[0] > 0 && timeouts[0] <= 60000)
  assert.deepEqual(out.samples.map(s => s.error), [null, 'The import ran out of time for sample files'])
  assert.equal(out.refused, null)
})

test('deleting a peer track, or failing to store it, removes the files it brought that no other track uses', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const code = "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")"
  const kickName = contentName('kick.wav', sha256(KICK))
  // addTrack fails: the file fetched for it goes
  t.mock.method(library, 'addTrack', async () => { throw new Error('Disk full') })
  const failed = await audioSyncService.importTracks(exportWith(remote, [strudelTrack('f', code)], [ref('f', 'kick.wav', KICK)]), peerFiles(KICK))
  assert.equal(failed.imported, 0)
  assert.equal(failed.errors[0].error, 'Disk full')
  assert.deepEqual(fs.readdirSync(SAMPLES), [])
  library.addTrack.mock.restore()

  // Two peer tracks share a file: deleting one keeps it, deleting both removes it
  await audioSyncService.importTracks(exportWith(remote, [strudelTrack('a', code), strudelTrack('b', `${code}// b\n`)], [ref('a', 'kick.wav', KICK), ref('b', 'kick.wav', KICK)]), peerFiles(KICK))
  const ids = (await library.getAllTracks()).map(tr => tr.id)
  assert.equal(ids.length, 2)
  const app = express()
  app.use('/api/audio', require('../../server/routes/audio'))
  const { url } = await listen(app, t)
  const del = (id) => fetch(`${url}/api/audio/library/${id}`, { method: 'DELETE' }).then(r => r.json())
  assert.deepEqual((await del(ids[0])).removedSamples, [])
  assert.deepEqual(fs.readdirSync(SAMPLES), [kickName])
  assert.deepEqual((await del(ids[1])).removedSamples, [kickName])
  assert.deepEqual(fs.readdirSync(SAMPLES), [])
})

test('a dry run fetches nothing; without an address the files are reported missing', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const peer = peerFiles(KICK)
  const exported = exportWith(remote, [strudelTrack('d', "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")")], [ref('d', 'kick.wav', KICK)])
  const dry = await audioSyncService.importTracks(exported, { ...peer, dryRun: true })
  assert.equal(dry.imported, 1)
  assert.deepEqual(peer.calls, [])

  // The default fetcher: a peer without an endpoint (relay only) has no address to fetch from
  federation.getPeer(peerId('void-remote01')).endpoint = null
  const result = await audioSyncService.importTracks(exported)
  assert.equal(result.imported, 1)
  assert.match((await storedPeerTrack()).provenance.samples[0].error, /no address to fetch sample files from/)
})

test('rewriting touches only the sample references the renderer reads, at their positions', () => {
  const code = "samples({ a: 'samples/kick.wav', b: \"samples/ki\\ck.wav\", c: `samples/kick.wav` }) // samples/kick.wav\n$: s('samples/kick.wavx')"
  assert.equal(rewriteSampleRefs(code, { 'kick.wav': 'kick-0123456789ab.wav' }),
    "samples({ a: 'samples/kick-0123456789ab.wav', b: \"samples/kick-0123456789ab.wav\", c: `samples/kick-0123456789ab.wav` }) // samples/kick.wav\n$: s('samples/kick.wavx')")
  assert.equal(contentName(`${'a'.repeat(123)}.wav`, 'f'.repeat(64)).length, 127)
})

// #350: files for a peer that cannot be fetched from, and files that did not arrive the first time

const KICK_CODE = "samples({ kick: 'samples/kick.wav' })\n$: s(\"kick\")"
const relayOnly = (remote) => {
  known(remote)
  federation.getPeer(remote.identity.serverId).endpoint = `relay://${remote.identity.serverId}`
  return remote
}

test('an export can carry its sample files; a peer reached only through the relay gets them from it', async (t) => {
  fresh(t)
  const remote = relayOnly(remoteServer('void-remote01'))
  const exported = exportWith(remote, [strudelTrack('inline', KICK_CODE)], [ref('inline', 'kick.wav', KICK)])
  // Without the files: nothing to fetch from
  const bare = await audioSyncService.importTracks(exported)
  assert.equal(bare.imported, 1)
  assert.match((await storedPeerTrack()).provenance.samples[0].error, /Not in the export, and the peer has no address/)

  // With them: kept like a fetched file. Wrong bytes under a hash are refused like a wrong answer.
  fresh(t)
  relayOnly(remote)
  const carried = { ...exported, sampleFiles: { [sha256(KICK)]: KICK.toString('base64') } }
  assert.equal((await audioSyncService.importTracks(carried)).imported, 1)
  const kickName = contentName('kick.wav', sha256(KICK))
  assert.deepEqual(fs.readFileSync(path.join(SAMPLES, kickName)), KICK)
  assert.equal((await storedPeerTrack()).provenance.samples[0].storedAs, kickName)

  fresh(t)
  relayOnly(remote)
  const forged = { ...exported, sampleFiles: { [sha256(KICK)]: OWNER_KICK.toString('base64') } }
  assert.equal((await audioSyncService.importTracks(forged)).imported, 1)
  assert.match((await storedPeerTrack()).provenance.samples[0].error, /not the one the signed manifest lists/)
  assert.equal(fs.existsSync(path.join(SAMPLES, kickName)), false)
})

test('only well-formed inline files within the caps are read', () => {
  const files = inlineSampleFiles({ [sha256(KICK)]: KICK.toString('base64'), 'not-a-hash': 'AAAA', [sha256(HAT)]: 42 })
  assert.deepEqual([...files.keys()], [sha256(KICK)])
  for (const bad of [null, 'text', [KICK.toString('base64')]]) assert.equal(inlineSampleFiles(bad).size, 0)
})

test('the owner\'s export carries the files when asked, within the federation body cap; a peer\'s never does', async (t) => {
  fresh(t)
  fs.mkdirSync(SAMPLES, { recursive: true })
  fs.writeFileSync(path.join(SAMPLES, 'kick.wav'), KICK)
  // Past what one export may carry (5 MiB of JSON by default): listed, not carried
  const big = encodeWav({ sampleRate: 44100, samples: new Float32Array(3 * 1024 * 1024).fill(0.25) })
  fs.writeFileSync(path.join(SAMPLES, 'big.wav'), big)
  writeLocalTrack('strudel-a', "samples({ k: 'samples/kick.wav', b: 'samples/big.wav' })\n$: s(\"k b\")")
  writeLocalTrack('strudel-b', KICK_CODE)

  const plain = await audioSyncService.exportTracks({})
  assert.equal(plain.sampleFiles, undefined)
  const carried = await audioSyncService.exportTracks({}, { includeSampleFiles: true })
  assert.deepEqual(Object.keys(carried.sampleFiles), [sha256(KICK)])
  assert.equal(carried.sampleFilesLeftOut, 1)
  assert.deepEqual(Buffer.from(carried.sampleFiles[sha256(KICK)], 'base64'), KICK)
  assert.equal(carried.manifest.samples.length, 3)

  const app = express()
  app.use(express.json())
  app.use('/api/federation', federationRoutes)
  const { url } = await listen(app, t)
  const post = (body, headers = {}) => fetch(`${url}/api/federation/audio/export`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(r => r.json())
  assert.deepEqual(Object.keys((await post({ includeSampleFiles: true })).data.sampleFiles), [sha256(KICK)])
  assert.equal((await post({})).data.sampleFiles, undefined)
})

test('a file that did not arrive is fetched again on a later import from the same server', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const exported = exportWith(remote, [strudelTrack('later', KICK_CODE)], [ref('later', 'kick.wav', KICK)])
  const first = await audioSyncService.importTracks(exported, { fetchSample: async () => ({ error: 'HTTP 503' }) })
  assert.equal(first.imported, 1)
  const before = await storedPeerTrack()
  assert.equal(before.provenance.samples[0].storedAs, null)

  // An import from another server never fetches for this server's tracks
  const other = known(remoteServer('void-remote02'))
  const elsewhere = peerFiles(KICK)
  assert.equal((await audioSyncService.importTracks(signedExport('audio', other, [], { wallet }), elsewhere)).samplesFilled, 0)
  assert.deepEqual(elsewhere.calls, [])

  // A later sync: the track is a duplicate, its missing file is fetched by the hash recorded the first time
  const peer = peerFiles(KICK)
  const later = await audioSyncService.importTracks(exportWith(remote, [], []), peer)
  assert.deepEqual([later.imported, later.samplesFilled], [0, 1])
  assert.deepEqual(peer.calls, [sha256(KICK)])
  const after = await storedPeerTrack()
  const kickName = contentName('kick.wav', sha256(KICK))
  assert.deepEqual(after.provenance.samples, [{ ...before.provenance.samples[0], storedAs: kickName, error: null }])
  assert.equal(after.audioCode, before.audioCode)
  assert.equal(library.needsReview(after), true)
  assert.deepEqual(fs.readFileSync(path.join(SAMPLES, kickName)), KICK)

  // Nothing left to fetch: nothing is asked for
  const again = peerFiles(KICK)
  assert.equal((await audioSyncService.importTracks(exportWith(remote, [], []), again)).samplesFilled, 0)
  assert.deepEqual(again.calls, [])
})

test('the owner can fetch a track\'s missing files again from the server it came from', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  await audioSyncService.importTracks(exportWith(remote, [strudelTrack('btn', KICK_CODE)], [ref('btn', 'kick.wav', KICK)]), { fetchSample: async () => ({ error: 'HTTP 503' }) })
  const { id } = await storedPeerTrack()

  // The peer's server answers the sample route
  const peerApp = express()
  const served = []
  peerApp.get('/api/federation/audio/samples/:hash', (req, res) => {
    served.push(req.params.hash)
    return req.params.hash === sha256(KICK) ? res.type('application/octet-stream').send(KICK) : res.status(404).end()
  })
  const peerServer = await listen(peerApp, t)
  federation.getPeer(peerId('void-remote01')).endpoint = peerServer.url

  const app = express()
  app.use('/api/audio', require('../../server/routes/audio'))
  app.use(createErrorHandler())
  const { url } = await listen(app, t)
  const fetchAgain = (trackId) => fetch(`${url}/api/audio/library/${trackId}/samples/fetch`, { method: 'POST' })
  const res = await fetchAgain(id)
  const body = await res.json()
  assert.equal(res.status, 200)
  assert.equal(body.filled, 1)
  assert.equal(body.samples[0].storedAs, contentName('kick.wav', sha256(KICK)))
  assert.deepEqual(served, [sha256(KICK)])

  // Nothing missing now; an unknown track; a relay-only source reports why
  assert.equal((await fetchAgain(id)).status, 409)
  assert.equal((await fetchAgain('no-such-track')).status, 404)
})

test('a relay-only source: fetching again says why nothing came', async (t) => {
  fresh(t)
  const remote = relayOnly(remoteServer('void-remote01'))
  await audioSyncService.importTracks(exportWith(remote, [strudelTrack('r', KICK_CODE)], [ref('r', 'kick.wav', KICK)]))
  const { id } = await storedPeerTrack()
  const result = await audioSyncService.refetchTrackSamples(id)
  assert.equal(result.filled, 0)
  assert.match(result.samples[0].error, /no address to fetch sample files from/)
})

// An import that fills missing files for a track while that track is deleted
const importWithMissing = async (remote, id) => {
  await audioSyncService.importTracks(exportWith(remote, [strudelTrack(id, KICK_CODE)], [ref(id, 'kick.wav', KICK)]), { fetchSample: async () => ({ error: 'HTTP 503' }) })
  return (await storedPeerTrack()).id
}

test('a track deleted while its files are fetched again: the import goes on and the files go with it', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const id = await importWithMissing(remote, 'gone')
  // Deleted (outside the lock) while its file is being fetched: the update finds no track
  const fetchSample = async (hash) => {
    await library.deleteTrack(id)
    return { bytes: KICK }
  }
  const result = await audioSyncService.importTracks(exportWith(remote, [], []), { fetchSample })
  assert.deepEqual([result.success, result.samplesFilled], [true, 0])
  assert.deepEqual(fs.readdirSync(SAMPLES), [])

  // Gone before it is read: skipped
  fresh(t)
  known(remote)
  await importWithMissing(remote, 'gone2')
  t.mock.method(library, 'getTrackById', async () => null)
  const peer = peerFiles(KICK)
  const skipped = await audioSyncService.importTracks(exportWith(remote, [], []), peer)
  assert.deepEqual([skipped.success, skipped.samplesFilled], [true, 0])
  assert.deepEqual(peer.calls, [])
})

test('deleting a track waits for a running import', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const id = await importWithMissing(remote, 'held')
  let release
  const gate = new Promise(resolve => { release = resolve })
  let fetching
  const started = new Promise(resolve => { fetching = resolve })
  const importing = audioSyncService.importTracks(exportWith(remote, [], []), {
    fetchSample: async () => { fetching(); await gate; return { bytes: KICK } }
  })
  await started

  const app = express()
  app.use('/api/audio', require('../../server/routes/audio'))
  app.use(createErrorHandler())
  const { url } = await listen(app, t)
  let deleted = false
  const deleting = fetch(`${url}/api/audio/library/${id}`, { method: 'DELETE' }).then(r => r.json()).then(body => { deleted = true; return body })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(deleted, false)

  release()
  assert.equal((await importing).samplesFilled, 1)
  // The delete runs after the import stored the file, and takes it with the track
  assert.deepEqual((await deleting).removedSamples, [contentName('kick.wav', sha256(KICK))])
  assert.deepEqual(fs.readdirSync(SAMPLES), [])
})

test('fetching again follows FEDERATION_REQUIRE_VERIFIED_PEERS, as imports do', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote01'))
  const id = await importWithMissing(remote, 'seen')
  federation.setTrustLevel(peerId('void-remote01'), 'seen')
  t.after(() => { delete process.env.FEDERATION_REQUIRE_VERIFIED_PEERS })
  process.env.FEDERATION_REQUIRE_VERIFIED_PEERS = 'true'
  await assert.rejects(audioSyncService.refetchTrackSamples(id), /not verified or trusted/)
})
