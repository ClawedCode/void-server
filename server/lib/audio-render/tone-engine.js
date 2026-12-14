// The Tone.js engine (MIT, installed with the client): the code checks of validate.js and the offline
// render of runner.js behind the engine interface of engines.js.
const { checkCode } = require('./validate')
const { createAudioRenderRunner } = require('./runner')
const { loadInstalledTone } = require('./harness')

const NOT_INSTALLED = 'Tone.js is not installed (run npm install --prefix client)'

// runner: a ready Tone runner (tests); otherwise one is made on the shared pageRunner at first render
const createToneEngine = ({ runner = null, pageRunner = null, loadTone = loadInstalledTone } = {}) => {
  let toneRunner = runner
  const getRunner = () => toneRunner || (toneRunner = createAudioRenderRunner({ pageRunner, loadTone }))
  return {
    id: 'tone',
    name: 'Tone.js',
    license: 'MIT',
    source: 'https://github.com/Tonejs/Tone.js',
    liveSupported: true,
    status: async () => {
      const tone = loadTone()
      return { installed: !!tone, available: !!tone, version: tone?.version || null, reason: tone ? null : NOT_INSTALLED }
    },
    check: async (code) => checkCode(code),
    render: ({ code, durationSec, sampleRate, channels, signal, onProgress }) =>
      getRunner().render({ code, durationSec, sampleRate, channels }, { onProgress, signal }),
    // A runner made here shares the page runner, which its owner closes
    close: () => (runner ? runner.close() : Promise.resolve())
  }
}

module.exports = { createToneEngine }
