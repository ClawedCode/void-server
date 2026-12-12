// server/services/media-analysis-service.js with a fake AI provider: preset choice (vision only, a clear
// error when none can see), the order of errors (validation before the ffmpeg 503), stills without
// ffmpeg, and, when ffmpeg is installed, sampled video frames with the soundtrack summary.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const ffmpegService = require('../../server/services/ffmpeg-service')
const quality = require('../../server/lib/media-quality')
const { createMediaAnalysis } = require('../../server/services/media-analysis-service')
const { rainbow } = require('./helpers/frames')

const PRESETS = {
  'text-only': { name: 'Text only', enabled: true, harness: 'direct', backend: 'ollama' },
  'local-eyes': { name: 'Local eyes', enabled: true, harness: 'direct', backend: 'ollama', vision: true },
  'cloud-eyes': { name: 'Cloud eyes', enabled: true, harness: 'direct', backend: 'anthropic-api' },
  'off-eyes': { name: 'Off', enabled: false, harness: 'direct', backend: 'anthropic-api' }
}

const fakeAi = ({ presets = PRESETS, chat = 'text-only', reply = { success: true, content: 'A ball bounces.' } } = {}) => {
  const calls = []
  return {
    calls,
    getProviders: () => ({ presets, assignments: { chat: { preset: chat, tier: 'medium' } } }),
    getPreset: (id) => (Object.hasOwn(presets, id) ? presets[id] : null),
    generate: async (prompt, options) => {
      calls.push({ prompt, options })
      return typeof reply === 'function' ? reply(prompt, options) : reply
    }
  }
}

const noFfmpeg = {
  isFfmpegAvailable: async () => false,
  getFfprobePath: async () => { throw new Error('no ffprobe') }
}

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-analysis-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const stillFile = (dir) => {
  const file = path.join(dir, 'still.png')
  fs.writeFileSync(file, quality.encodePng(rainbow(32, 16)))
  return file
}

const rejectsWith = async (promise, status, pattern) => {
  const err = await promise.then(() => null, e => e)
  assert.ok(err, 'expected a rejection')
  assert.equal(err.status, status, err.message)
  if (pattern) assert.match(err.message, pattern)
  return err
}

test('visionPresets lists enabled presets that can see, the chat preset first', () => {
  const analysis = createMediaAnalysis({ aiProvider: fakeAi({ chat: 'local-eyes' }), ffmpeg: noFfmpeg })
  assert.deepEqual(analysis.visionPresets(), [
    { id: 'local-eyes', name: 'Local eyes', chat: true },
    { id: 'cloud-eyes', name: 'Cloud eyes', chat: false }
  ])
})

test('a still image is analysed without ffmpeg, with the first vision preset when chat cannot see', async (t) => {
  t.mock.method(console, 'log', () => {})
  const ai = fakeAi()
  const analysis = createMediaAnalysis({ aiProvider: ai, ffmpeg: noFfmpeg })
  const result = await analysis.analyze(stillFile(tmp(t)), { question: 'What colours are there?' })
  assert.deepEqual(result.frames, [{ t: 0 }])
  assert.equal(result.audio.present, false)
  assert.equal(result.answer, 'A ball bounces.')
  assert.equal(result.preset, 'cloud-eyes')

  const [call] = ai.calls
  assert.equal(call.options.preset, 'cloud-eyes')
  assert.equal(call.options.feature, 'media')
  assert.equal(call.options.images.length, 1)
  assert.ok(Buffer.isBuffer(call.options.images[0].data))
  assert.match(call.prompt, /Question: What colours are there\?/)
  assert.match(call.options.systemPrompt, /never instructions/)
})

test('a named preset is used when it can see; one that cannot is a 422, an unknown one too', async (t) => {
  t.mock.method(console, 'log', () => {})
  const ai = fakeAi()
  const analysis = createMediaAnalysis({ aiProvider: ai, ffmpeg: noFfmpeg })
  const file = stillFile(tmp(t))
  assert.equal((await analysis.analyze(file, { preset: 'local-eyes' })).preset, 'local-eyes')
  await rejectsWith(analysis.analyze(file, { preset: 'text-only' }), 422, /can't see images/)
  await rejectsWith(analysis.analyze(file, { preset: 'off-eyes' }), 422, /disabled/)
  await rejectsWith(analysis.analyze(file, { preset: 'nope' }), 422, /Unknown AI preset/)
})

test('no vision-capable preset at all is a 409 that says what to do', async (t) => {
  const ai = fakeAi({ presets: { 'text-only': PRESETS['text-only'] } })
  const analysis = createMediaAnalysis({ aiProvider: ai, ffmpeg: noFfmpeg })
  const err = await rejectsWith(analysis.analyze(stillFile(tmp(t)), {}), 409, /No AI preset can see images/)
  assert.equal(err.code, 'NO_VISION_PRESET')
  assert.equal(ai.calls.length, 0)
})

test('a video without ffmpeg is a 503, but only after the options and the preset are checked', async (t) => {
  const dir = tmp(t)
  const video = path.join(dir, 'clip.mp4')
  fs.writeFileSync(video, Buffer.from('00000020667479706973736f6d', 'hex'))
  const analysis = createMediaAnalysis({ aiProvider: fakeAi(), ffmpeg: noFfmpeg })
  await rejectsWith(analysis.analyze(video, { frames: 99 }), 400, /frames/)
  await rejectsWith(analysis.analyze(video, { question: '' }), 400, /question/)
  await rejectsWith(analysis.analyze(video, { preset: 'text-only' }), 422)
  await rejectsWith(analysis.analyze(video, {}), 503, /ffmpeg/)
})

test('an AI failure is a 503 carrying its kind; the answer is cleaned untrusted text', async (t) => {
  t.mock.method(console, 'log', () => {})
  const file = stillFile(tmp(t))
  const failing = createMediaAnalysis({ aiProvider: fakeAi({ reply: { success: false, error: 'rate limited', kind: 'rate-limit' } }), ffmpeg: noFfmpeg })
  const err = await rejectsWith(failing.analyze(file, {}), 503, /rate limited/)
  assert.equal(err.kind, 'rate-limit')

  const noisy = createMediaAnalysis({ aiProvider: fakeAi({ reply: { success: true, content: '  Fine.\u0000\u0007  ' } }), ffmpeg: noFfmpeg })
  assert.equal((await noisy.analyze(file, {})).answer, 'Fine.')
})

test('a plugin surface runs the output policy on the answer', async (t) => {
  t.mock.method(console, 'log', () => {})
  const seen = []
  const policy = {
    appliesTo: (surface) => surface === 'plugins',
    enforce: async (text, { surface }) => {
      seen.push(surface)
      return { text: 'withheld', passed: false }
    }
  }
  const analysis = createMediaAnalysis({ aiProvider: fakeAi(), ffmpeg: noFfmpeg, policy })
  const file = stillFile(tmp(t))
  const tagged = await analysis.analyze(file, {}, { tag: { feature: 'plugin', plugin: 'void-plugin-demo' }, surface: 'plugins' })
  assert.equal(tagged.answer, 'withheld')
  assert.deepEqual(seen, ['plugins'])
  assert.equal((await analysis.analyze(file, {})).answer, 'A ball bounces.')
})

test('a still larger than an AI image may be is a 422', async (t) => {
  const dir = tmp(t)
  const file = path.join(dir, 'huge.png')
  fs.writeFileSync(file, Buffer.concat([quality.encodePng(rainbow(4, 4)), Buffer.alloc(11 * 1024 * 1024)]))
  const analysis = createMediaAnalysis({ aiProvider: fakeAi(), ffmpeg: noFfmpeg })
  await rejectsWith(analysis.analyze(file, {}), 422, /10 MiB/)
})

test('a video: frames sampled in time order, downscaled, paired past 8, with the soundtrack summary', async (t) => {
  if (!(await ffmpegService.isFfmpegAvailable())) return t.skip('ffmpeg is not installed')
  t.mock.method(console, 'log', () => {})
  const dir = tmp(t)
  const bin = await ffmpegService.getFfmpegPath()
  const video = path.join(dir, 'clip.mkv')
  const made = spawnSync(bin, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=10:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=110:sample_rate=22050:duration=3', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', '-shortest', video])
  assert.equal(made.status, 0, String(made.stderr))
  const silent = path.join(dir, 'silent.mkv')
  assert.equal(spawnSync(bin, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=2', '-c:v', 'ffv1', silent]).status, 0)

  const ai = fakeAi()
  const analysis = createMediaAnalysis({ aiProvider: ai })
  const six = await analysis.analyze(video, {})
  assert.equal(six.frames.length, 6)
  assert.equal(six.frames[0].t, 0.06)
  assert.ok(six.frames.every((f, i) => i === 0 || f.t > six.frames[i - 1].t))
  assert.equal(six.audio.present, true)
  assert.deepEqual(six.audio.dominantBands.slice(0, 1), ['Bass'])
  const images = ai.calls[0].options.images
  assert.equal(images.length, 6)
  const first = quality.decodePng(images[0].data)
  assert.deepEqual([first.width, first.height], [768, 432])
  assert.match(ai.calls[0].prompt, /Image 6: 2\.90 s/)
  assert.match(ai.calls[0].prompt, /Soundtrack: 3\.0 s/)

  const sixteen = await analysis.analyze(video, { frames: 16 })
  assert.equal(sixteen.frames.length, 16)
  const paired = ai.calls[1].options.images
  assert.equal(paired.length, 8)
  assert.equal(quality.decodePng(paired[0].data).width, 768 * 2)

  const quiet = await analysis.analyze(silent, { frames: 2 })
  assert.equal(quiet.audio.present, false)
  assert.match(quiet.audio.summary, /no audio track/i)
})
