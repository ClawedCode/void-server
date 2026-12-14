// The client's sample name suggestions (client/src/lib/sampleFiles.js) agree with the server's name rule
// (server/services/audio-samples-service.js): every suggested name is one the server accepts.
const test = require('node:test')
const assert = require('node:assert/strict')
const { nameProblem, EXTENSIONS } = require('../../server/services/audio-samples-service')

const load = () => import('../../client/src/lib/sampleFiles.js')

test('the client knows the same audio extensions as the server', async () => {
  const { SAMPLE_EXTENSIONS } = await load()
  assert.deepEqual([...SAMPLE_EXTENSIONS].sort(), [...EXTENSIONS].sort())
})

test('a file name becomes a name the server accepts, or null without an audio extension', async () => {
  const { sampleNameFor, isSampleName } = await load()
  const cases = {
    'kick.wav': 'kick.wav',
    'My Kick (1).WAV': 'My-Kick-1.wav',
    '  __808 snare!!.mp3': '808-snare.mp3',
    'C:\\samples\\pad.ogg': 'pad.ogg',
    'folder/hat.flac': 'hat.flac',
    'ü.wav': 'sample.wav',
    'kick.v2.opus': 'kick.v2.opus',
    [`${'x'.repeat(300)}.webm`]: `${'x'.repeat(122)}.webm`
  }
  for (const [file, expected] of Object.entries(cases)) {
    const name = sampleNameFor(file)
    assert.equal(name, expected, file)
    assert.equal(isSampleName(name), true, file)
    assert.equal(nameProblem(name), null, file)
  }
  for (const file of ['kick', 'kick.txt', '.wav', '', null]) assert.equal(sampleNameFor(file), null, String(file))
  for (const name of ['my kick.wav', '-a.wav', 'a.txt', `${'a'.repeat(124)}.wav`]) {
    assert.equal(isSampleName(name), false, name)
    assert.notEqual(nameProblem(name), null, name)
  }
})

test('the snippet names the file the way a track uses it', async () => {
  const { sampleSnippet } = await load()
  assert.equal(sampleSnippet('kick.wav'), "samples({ kick: 'samples/kick.wav' })")
  assert.equal(sampleSnippet('808-Snare.v2.mp3'), "samples({ s808_snare_v2: 'samples/808-Snare.v2.mp3' })")
})
