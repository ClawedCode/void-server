const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const library = require('../../server/services/audio-library-service')

test('deleting a track also removes its rendered audio file', async () => {
  const id = library.generateTrackId()
  await library.addTrack(id, 'const synth = 1;', { mood: 'calm' })
  const wav = path.join(library.LIBRARY_DIR, `${id}.wav`)
  fs.writeFileSync(wav, 'RIFF')

  await library.deleteTrack(id)

  assert.equal(fs.existsSync(wav), false)
  assert.equal(fs.existsSync(path.join(library.LIBRARY_DIR, `${id}.json`)), false)
})
