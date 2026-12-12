// ffmpeg-backed checks on short generated videos. Skipped when ffmpeg is not installed (they never
// trigger the ffmpeg download).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const ffmpeg = require('../../server/services/ffmpeg-service')
const quality = require('../../server/lib/media-quality')

let dir = null
let ffmpegPath = null
const videos = {}

// Lossless (ffv1) so the generated pixels survive encoding exactly
const make = (name, source, filters = []) => {
  const file = path.join(dir, `${name}.mkv`)
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, ...(filters.length ? ['-vf', filters.join(',')] : []), '-c:v', 'ffv1', file]
  const out = spawnSync(ffmpegPath, args)
  assert.equal(out.status, 0, String(out.stderr))
  return file
}

test.before(async () => {
  if (!(await ffmpeg.isFfmpegAvailable())) return
  ffmpegPath = await ffmpeg.getFfmpegPath()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-video-'))
  videos.testsrc = make('testsrc', 'testsrc=size=96x64:rate=30:duration=2')
  videos.black = make('black', 'color=c=black:size=64x64:rate=30:duration=2')
  videos.strobe = make('strobe', 'color=c=black:size=64x64:rate=30:duration=2', ["geq=lum='255*mod(N,2)':cb=128:cr=128"])
  // A grey that brightens over 2 s, with a 220 Hz tone (lossless audio too)
  videos.withAudio = path.join(dir, 'with-audio.mkv')
  const out = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:size=96x64:rate=30:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=22050:duration=2',
    '-vf', "geq=lum='20+100*T':cb=128:cr=128", '-c:v', 'ffv1', '-c:a', 'pcm_s16le', '-shortest', videos.withAudio])
  assert.equal(out.status, 0, String(out.stderr))
})

test.after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

const needsFfmpeg = (fn) => async (t) => {
  if (!ffmpegPath) return t.skip('ffmpeg is not installed')
  return fn(t)
}

test('probeVideo reads size, frame rate and duration', needsFfmpeg(async () => {
  const info = await quality.probeVideo(videos.testsrc)
  assert.equal(info.width, 96)
  assert.equal(info.height, 64)
  assert.equal(info.fps, 30)
  assert.ok(Math.abs(info.duration - 2) < 0.1)
}))

test('analyzeVideoFlashSafety passes a test pattern and fails a strobe', needsFfmpeg(async () => {
  const safe = await quality.analyzeVideoFlashSafety(videos.testsrc)
  assert.equal(safe.passed, true)
  assert.equal(safe.fps, 30)
  assert.equal(safe.decodedFrames, 60)

  const strobe = await quality.analyzeVideoFlashSafety(videos.strobe)
  assert.equal(strobe.passed, false)
  assert.ok(strobe.maxFlashesPerSecond > 10)
  assert.equal(strobe.flashingAreaRatio, 1)
}))

test('flash analysis decodes at most maxSeconds of a long video and says so', needsFfmpeg(async () => {
  const capped = await quality.analyzeVideoFlashSafety(videos.testsrc, { maxSeconds: 1 })
  assert.equal(capped.decodedFrames, 30)
  assert.equal(capped.truncated, true)

  const full = await quality.analyzeVideoFlashSafety(videos.testsrc)
  assert.equal(full.truncated, false)
}))

test('sampleVideoFrames returns evenly spaced small RGB frames', needsFfmpeg(async () => {
  const frames = await quality.sampleVideoFrames(videos.testsrc, { samples: 6 })
  assert.equal(frames.length, 6)
  for (const f of frames) {
    assert.equal(f.width, 160)
    assert.equal(f.height, 160)
    assert.equal(f.data.length, 160 * 160 * 3)
  }
  assert.ok(quality.compareFrames(frames[0], frames[5]).meanAbsoluteDifference > 0)
}))

test('scoreVideo scores a test pattern above a black video', needsFfmpeg(async () => {
  const pattern = await quality.scoreVideo(videos.testsrc)
  const black = await quality.scoreVideo(videos.black)
  assert.ok(pattern.score > black.score, `${pattern.score} vs ${black.score}`)
  assert.ok(black.score <= 20)
  assert.ok(black.issues.length > 0)
}))

test('analyzeVideo combines flash, score and sequence results', needsFfmpeg(async () => {
  const result = await quality.analyzeVideo(videos.black)
  assert.equal(result.flash.passed, true)
  assert.equal(typeof result.score.score, 'number')
  assert.equal(result.sequence.passed, false)
  assert.ok(result.sequence.issues.some(i => i.code === 'black_screen'))
}))

test('a file that is not a video is a clear error', needsFfmpeg(async () => {
  const notVideo = path.join(dir, 'notes.txt')
  fs.writeFileSync(notVideo, 'plain text')
  await assert.rejects(quality.analyzeVideoFlashSafety(notVideo), /notes\.txt/)
  await assert.rejects(quality.probeVideo(path.join(dir, 'missing.mp4')), /missing\.mp4/)
}))

test('extractFrames decodes one frame per time at the requested size, in order', needsFfmpeg(async () => {
  const frames = await quality.extractFrames(videos.withAudio, [0.1, 1, 1.9], { width: 48, height: 32 })
  assert.deepEqual(frames.map(f => f.t), [0.1, 1, 1.9])
  for (const { frame } of frames) {
    assert.equal(frame.width, 48)
    assert.equal(frame.height, 32)
    assert.equal(frame.data.length, 48 * 32 * 3)
  }
  // The grey brightens with time, so later frames are brighter
  const lum = frames.map(({ frame }) => quality.analyzeFrame(frame).meanLuminance)
  assert.ok(lum[0] < lum[1] && lum[1] < lum[2], `luminance ${lum}`)
  // A time past the end gives no frame
  const past = await quality.extractFrames(videos.withAudio, [1, 30], { width: 48, height: 32 })
  assert.deepEqual(past.map(f => f.t), [1])
}))

test('hasAudioStream and extractAudioWav read the soundtrack', needsFfmpeg(async () => {
  assert.equal(await quality.hasAudioStream(videos.withAudio), true)
  assert.equal(await quality.hasAudioStream(videos.testsrc), false)
  const wav = await quality.extractAudioWav(videos.withAudio, path.join(dir, 'audio.wav'))
  const { parseWav } = require('../../server/lib/audio/wav')
  const { samples, sampleRate } = parseWav(fs.readFileSync(wav))
  assert.equal(sampleRate, 22050)
  assert.ok(Math.abs(samples.length / sampleRate - 2) < 0.05)
}))
