// The audio library builds every file name from a track id, so the library itself refuses an id that is
// not one plain path segment, in every function that takes one, whatever its caller checked. Moods are
// labels and index keys: a mood can never reach Object.prototype. Tracks that came from a peer wait for
// the owner's approval, including the ones imported before ids were derived from a hash.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
const { HOSTILE_IDS } = require('./helpers/hostile-ids')
const { listFiles } = require('./helpers/snapshot-fixture')

// The library resolves data/ when loaded: point it at a fresh directory first
const DATA = tmpDir('audio-library-ids-')
process.env.VOID_DATA_DIR = DATA
const library = require('../../server/services/audio-library-service')

const LIBRARY = path.join(DATA, 'audio', 'library')
const CODE = "const synth = new Tone.Synth().toDestination()\nTone.Transport.bpm.value = 96\n"
// As the old import wrote them: fed_<8 chars of the server id>_<20 chars of the remote id>
const LEGACY_ID = 'fed_remote01_training-2025-12-01-'
const LEGACY_UNSAFE_ID = 'fed_remote01_../../secret'
const legacy = (id, mood = 'ambient') => ({ id, mood, rating: null, source: 'federation', generatedAt: '2025-12-01T00:00:00.000Z' })

fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({
  version: 2,
  moods: { ambient: { slug: 'ambient', trackCount: 3, averageRating: 0 } },
  tracks: [{ id: 'local-1', mood: 'ambient', rating: null, source: 'training' }, legacy(LEGACY_ID), legacy(LEGACY_UNSAFE_ID, '__proto__')]
}))
fs.writeFileSync(path.join(LIBRARY, 'local-1.json'), JSON.stringify({ id: 'local-1', mood: 'ambient', rating: null, source: 'training' }))
fs.writeFileSync(path.join(LIBRARY, 'local-1.js'), CODE)
fs.writeFileSync(path.join(LIBRARY, `${LEGACY_ID}.json`), JSON.stringify(legacy(LEGACY_ID)))
fs.writeFileSync(path.join(LIBRARY, `${LEGACY_ID}.js`), CODE)
// What a traversal would read, overwrite or delete: files next to the library, not in it
for (const ext of ['json', 'js', 'wav']) fs.writeFileSync(path.join(DATA, 'audio', `secret.${ext}`), JSON.stringify({ id: 'secret', mood: 'ambient' }))

// Every file under data/, with its content
const snapshot = () => listFiles(DATA).map(file => [file, fs.readFileSync(path.join(DATA, file), 'utf8')])

const refused = (call) => assert.rejects(call, (err) => {
  assert.equal(err.status, 400)
  assert.equal(err.message, 'Invalid track id')
  return true
})

test('every library function refuses an id that is not one plain path segment, and touches nothing', async (t) => {
  t.mock.method(console, 'log', () => {})
  const before = snapshot()
  const wav = Buffer.from('RIFF')
  for (const id of HOSTILE_IDS) {
    await refused(() => library.getTrackById(id))
    await refused(() => library.findTrackAudio(id))
    await refused(() => library.updateTrackMood(id, 'ambient'))
    await refused(() => library.updateTrackMetadata(id, { rating: 5 }))
    await refused(() => library.approveTrack(id))
    await refused(() => library.deleteTrack(id))
    await refused(() => library.addTrack(id, CODE, { mood: 'ambient' }))
    await refused(() => library.addAudioTrack(id, wav, {}))
  }
  assert.deepEqual(snapshot(), before)
})

test('a mood is a label: it cannot be a path or reach Object.prototype', async (t) => {
  t.mock.method(console, 'log', () => {})
  const before = snapshot()
  for (const mood of ['__proto__', '../moods/x', 'a/b', 'nul\0', 'x'.repeat(81), 42, {}, ['calm']]) {
    await assert.rejects(() => library.addTrack('mood-probe', CODE, { mood }), { status: 400, message: 'Invalid mood' })
    await assert.rejects(() => library.updateTrackMood('local-1', mood), { status: 400, message: 'Invalid mood' })
  }
  assert.deepEqual(snapshot(), before)

  // A slug that names something on Object.prototype is an ordinary mood
  await library.addTrack('mood-constructor', CODE, { mood: 'constructor' })
  await library.updateTrackMood('mood-constructor', 'Lo-Fi Downtempo Trip Hop')
  await library.deleteTrack('mood-constructor')
  const index = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'index.json'), 'utf8'))
  assert.equal(index.moods.constructor.trackCount, 0)
  assert.equal(index.moods['Lo-Fi Downtempo Trip Hop'].trackCount, 0)
  assert.equal(Object.trackCount, undefined)
  assert.equal({}.trackCount, undefined)
})

test('an index entry with an unsafe id from an older import can be removed, without touching a file', async (t) => {
  t.mock.method(console, 'log', () => {})
  assert.ok((await library.getAllTracks()).some(track => track.id === LEGACY_UNSAFE_ID))
  await refused(() => library.getTrackById(LEGACY_UNSAFE_ID))

  await library.deleteTrack(LEGACY_UNSAFE_ID)

  assert.equal((await library.getAllTracks()).some(track => track.id === LEGACY_UNSAFE_ID), false)
  for (const ext of ['json', 'js', 'wav']) assert.ok(fs.existsSync(path.join(DATA, 'audio', `secret.${ext}`)), ext)
  // Its mood was "__proto__": the count that was taken down is not Object.prototype's
  assert.equal({}.trackCount, undefined)
  await refused(() => library.deleteTrack(LEGACY_UNSAFE_ID))
})

test('a track imported under the old id scheme stays readable and waits for approval like any peer track', async (t) => {
  t.mock.method(console, 'log', () => {})
  const track = await library.getTrackById(LEGACY_ID)
  assert.equal(track.audioCode, CODE)
  assert.equal(library.needsReview(track), true)
  assert.equal(library.needsReview(await library.getTrackById('local-1')), false)

  await assert.rejects(() => library.approveTrack('local-1'), { status: 409 })
  await assert.rejects(() => library.approveTrack('no-such-track'), { status: 404 })

  const approved = await library.approveTrack(LEGACY_ID)
  assert.equal(approved.review.status, 'approved')
  assert.ok(Date.parse(approved.review.approvedAt))
  // The fingerprint is taken from the code on this server
  assert.equal(approved.fingerprint.bpm, 96)
  const stored = await library.getTrackById(LEGACY_ID)
  assert.equal(library.needsReview(stored), false)
  assert.equal((await library.getAllTracks()).find(entry => entry.id === LEGACY_ID).review.status, 'approved')
  await assert.rejects(() => library.approveTrack(LEGACY_ID), { status: 409 })
})
