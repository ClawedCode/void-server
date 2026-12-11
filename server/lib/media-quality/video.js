// Video decoding for the quality checks: ffprobe for size, frame rate and duration, ffmpeg for small
// RGB24 frames streamed from stdout. Always argument arrays, never a shell. The input is read only
// through ffmpeg's file protocol, so a playlist inside a video file cannot reach the network.
const { spawn } = require('child_process')
const path = require('path')
const ffmpeg = require('../../services/ffmpeg-service')
const { createFlashAnalyzer } = require('./flash')
const { assessFrameSequence } = require('./frame-checks')
const { scoreFrames } = require('./score')

// Frames are decoded at this size (aspect ratio is not kept: the checks work on area ratios)
const DECODE_SIZE = 160
const FRAME_BYTES = DECODE_SIZE * DECODE_SIZE * 3
// Flash analysis decodes every frame, so longer videos are checked only up to this point
const MAX_FLASH_SECONDS = 600

// Errors about the file itself (unreadable, not a video, too short), as opposed to bugs
const decodeError = (message) => Object.assign(new Error(message), { code: 'MEDIA_DECODE_FAILED' })

const target = (videoPath) => {
  const abs = path.resolve(videoPath)
  return { abs, name: path.basename(abs), input: `file:${abs}` }
}

// Last line of ffmpeg/ffprobe output, without the absolute path or the exit-code prefix
const lastLine = (text, { abs, name, input }) => text.trim().split('\n').pop()
  .replace(/^ff(?:mpeg|probe) exited with code -?\d+:\s*/, '').split(input).join(name).split(abs).join(name).trim()

const parseRate = (rate) => {
  const [num, den = '1'] = String(rate || '').split('/')
  const value = Number(num) / Number(den)
  return Number.isFinite(value) && value > 0 ? { value, rate } : null
}

const probeVideo = async (videoPath) => {
  const file = target(videoPath)
  await ffmpeg.getFfprobePath()
  const { stdout } = await ffmpeg.runFfprobe([
    '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate:format=duration', '-of', 'json', file.input
  ]).catch((err) => { throw decodeError(`Could not read ${file.name}: ${lastLine(err.message, file)}`) })
  const info = JSON.parse(stdout)
  const stream = info.streams && info.streams[0]
  if (!stream) throw decodeError(`${file.name} has no video stream`)
  const fps = parseRate(stream.avg_frame_rate) || parseRate(stream.r_frame_rate)
  if (!fps) throw decodeError(`Could not determine the frame rate of ${file.name}`)
  const duration = Number(info.format && info.format.duration)
  return { width: stream.width, height: stream.height, fps: fps.value, rate: fps.rate, duration: duration > 0 ? duration : null }
}

// Streams DECODE_SIZE x DECODE_SIZE frames to onFrame; resolves with the number of frames decoded
const decodeFrames = async (videoPath, { filters = [], maxFrames, onFrame }) => {
  const file = target(videoPath)
  const bin = await ffmpeg.getFfmpegPath()
  const args = [
    '-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-i', file.input, '-an', '-sn', '-dn',
    '-vf', [...filters, `scale=${DECODE_SIZE}:${DECODE_SIZE}:flags=area`].join(','),
    ...(maxFrames ? ['-frames:v', String(maxFrames)] : []),
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'
  ]
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let pending = Buffer.alloc(0)
    let count = 0
    let stderr = ''
    let failed = null
    proc.stdout.on('data', (chunk) => {
      if (failed) return
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
      while (pending.length >= FRAME_BYTES) {
        const frame = { width: DECODE_SIZE, height: DECODE_SIZE, data: Buffer.from(pending.subarray(0, FRAME_BYTES)) }
        pending = pending.subarray(FRAME_BYTES)
        count++
        // A throwing consumer must not become an uncaught exception in this stream handler
        try {
          onFrame(frame)
        } catch (err) {
          failed = err
          proc.kill()
          return
        }
      }
    })
    proc.stderr.on('data', (data) => { stderr = (stderr + data).slice(-4000) })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (failed) return reject(failed)
      if (code !== 0) return reject(decodeError(`ffmpeg could not decode ${file.name}: ${lastLine(stderr, file) || `exit code ${code}`}`))
      resolve(count)
    })
  })
}

// Every frame at the video's own rate (constant-rate resampled), through the flash analyzer
const analyzeVideoFlashSafety = async (videoPath, { loop = true, maxSeconds = MAX_FLASH_SECONDS } = {}) => {
  const info = await probeVideo(videoPath)
  const analyzer = createFlashAnalyzer({ width: DECODE_SIZE, height: DECODE_SIZE, fps: info.fps })
  const maxFrames = Math.ceil(info.fps * maxSeconds)
  const count = await decodeFrames(videoPath, { filters: [`fps=${info.rate}`], maxFrames, onFrame: analyzer.addFrame })
  if (count < 2) throw decodeError(`${target(videoPath).name} has ${count} frame(s); flash analysis needs at least 2`)
  const truncated = count >= maxFrames && (!info.duration || info.duration > maxSeconds)
  return { ...analyzer.finish({ loop: loop && !truncated }), truncated }
}

// `samples` frames evenly spaced over the video's duration
const sampleVideoFrames = async (videoPath, { samples = 12 } = {}) => {
  if (!Number.isInteger(samples) || samples < 1) throw new Error(`samples must be a positive integer (got ${samples})`)
  const info = await probeVideo(videoPath)
  const { name } = target(videoPath)
  if (!info.duration) throw decodeError(`Could not determine the duration of ${name}`)
  const frames = []
  await decodeFrames(videoPath, { filters: [`fps=${(samples / info.duration).toFixed(6)}`], maxFrames: samples, onFrame: f => frames.push(f) })
  if (!frames.length) throw decodeError(`${name} has no decodable frames`)
  return frames
}

const scoreVideo = async (videoPath, options) => scoreFrames(await sampleVideoFrames(videoPath, options))

// Flash safety over every frame, plus the quality score and sequence checks over sampled frames
const analyzeVideo = async (videoPath) => {
  const flash = await analyzeVideoFlashSafety(videoPath)
  const frames = await sampleVideoFrames(videoPath)
  return { flash, score: scoreFrames(frames), sequence: assessFrameSequence(frames) }
}

module.exports = { probeVideo, analyzeVideoFlashSafety, sampleVideoFrames, scoreVideo, analyzeVideo }
