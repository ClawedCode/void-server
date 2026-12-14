// End to end: real whisper.cpp transcribes in the Docker sandbox. Opt-in: it runs only with
// VOID_TEST_WHISPER_DOCKER=1, VOID_TEST_WHISPER_MODEL naming a pinned model file (ggml-tiny.en.bin, for one) and
// the void-whisper:local image built from the current docker/whisper files (Settings › AI › Software, or
// `docker build` with the labels from server/lib/speech/docker.js buildArgs()). Without the opt-in it runs no
// Docker command at all. It never builds the image.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { createSpeechEngine } = require('../../server/lib/speech/whisper')
const { createSettingsStore } = require('../../server/lib/speech/settings')
const { createModelStore, MODELS } = require('../../server/lib/speech/models')

const model = process.env.VOID_TEST_WHISPER_MODEL
const modelId = model && MODELS.find(m => path.basename(model) === `ggml-${m.id}.bin`)?.id
const optIn = process.env.VOID_TEST_WHISPER_DOCKER === '1'
const skip = !optIn
  ? 'set VOID_TEST_WHISPER_DOCKER=1 (and VOID_TEST_WHISPER_MODEL) to transcribe in the Docker sandbox'
  : !modelId || !fs.existsSync(model)
    ? 'VOID_TEST_WHISPER_MODEL must name a pinned model file (ggml-<id>.bin)'
    : process.platform !== 'darwin'
      ? 'needs macOS say to speak the test sentence'
      : false

test('a spoken sentence comes back as text from the sandbox', { skip, timeout: 180000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-stt-docker-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const modelDir = path.join(dir, 'models')
  fs.mkdirSync(modelDir)
  fs.copyFileSync(model, path.join(modelDir, `ggml-${modelId}.bin`))
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ mode: 'docker', model: modelId }))
  const engine = createSpeechEngine({ settings: createSettingsStore({ file: path.join(dir, 'settings.json') }), models: createModelStore({ dir: modelDir }), tmpRoot: dir })
  const status = await engine.status()
  if (!status.available) return t.skip(`the whisper.cpp sandbox is not ready: ${status.reason}`)
  const wav = path.join(dir, 'speech.wav')
  execFileSync('say', ['-o', wav, '--file-format=WAVE', '--data-format=LEI16@16000', 'The quick brown fox jumps over the lazy dog.'])
  const result = await engine.transcribe({ wav: fs.readFileSync(wav) })
  assert.equal(result.mode, 'docker')
  assert.match(result.text.toLowerCase(), /quick brown fox/)
})
