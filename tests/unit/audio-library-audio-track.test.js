// Audio-only library tracks (no Tone.js code): the WAV sits next to the metadata, the index lists the track,
// duplicates are refused, and delete removes both files.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

// Its own data dir: other test processes share the runner's, and the library index is read-modify-write
process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-only-track-'))
const library = require('../../server/services/audio-library-service')

test('addAudioTrack writes the WAV and metadata, without a code file', async () => {
  const id = `audio-only-${crypto.randomBytes(4).toString('hex')}`
  const wav = Buffer.from('RIFF....WAVEfmt fake bytes')
  const track = await library.addAudioTrack(id, wav, { source: 'plugin:void-plugin-demo', render: { file: `${id}.wav`, format: 'wav' } })

  assert.equal(track.id, id)
  assert.equal(track.source, 'plugin:void-plugin-demo')
  assert.deepEqual(track.render, { file: `${id}.wav`, format: 'wav' })
  assert.deepEqual(fs.readFileSync(path.join(library.LIBRARY_DIR, `${id}.wav`)), wav)
  assert.equal(fs.existsSync(path.join(library.LIBRARY_DIR, `${id}.js`)), false)
  assert.ok((await library.getAllTracks()).some(t => t.id === id))
  const full = await library.getTrackById(id)
  assert.equal(full.audioCode, undefined)
  assert.deepEqual(await library.findTrackAudio(id), { file: path.join(library.LIBRARY_DIR, `${id}.wav`), ext: 'wav', size: wav.length })

  await assert.rejects(library.addAudioTrack(id, wav, {}), /already exists/)

  await library.deleteTrack(id)
  assert.equal(fs.existsSync(path.join(library.LIBRARY_DIR, `${id}.wav`)), false)
  assert.equal(fs.existsSync(path.join(library.LIBRARY_DIR, `${id}.json`)), false)
})
