// Soundtrack analysis of library tracks (GET /api/audio/library/:trackId/analysis). A track's rendered
// audio lives next to its metadata as data/audio/library/<trackId>.<ext>. WAV is analysed directly; other
// formats go through ffmpeg (argument array, temporary directory) when it is installed, else 415.
// Results are cached as data/audio/analysis/<sha256 of the audio bytes>.json.
const crypto = require('crypto')
const fs = require('fs').promises
const os = require('os')
const path = require('path')
const { dataPath } = require('../utils/data-dir')
const { readJson, writeJsonAtomic, withLock } = require('../lib/atomic-json')
const { assertSafeId } = require('../lib/safe-path')
const { HttpError } = require('../lib/http-error')
const { isWav, parseWav } = require('../lib/audio/wav')
const { analyzeSamples, serialize, KIND, VERSION } = require('../lib/audio/soundtrack-analysis')
const libraryService = require('./audio-library-service')
const ffmpegService = require('./ffmpeg-service')

const CACHE_DIR = dataPath('audio', 'analysis')
const AUDIO_EXTENSIONS = ['wav', 'flac', 'mp3', 'ogg', 'opus', 'm4a', 'aac']
const MAX_AUDIO_BYTES = 256 * 1024 * 1024
const MAX_SECONDS = 330

const findTrackAudio = async (trackId) => {
  for (const ext of AUDIO_EXTENSIONS) {
    const file = path.join(libraryService.LIBRARY_DIR, `${trackId}.${ext}`)
    const stat = await fs.stat(file).catch(() => null)
    if (stat?.isFile()) return { file, size: stat.size }
  }
  return null
}

// Any format ffmpeg reads -> mono 16-bit WAV bytes, at most MAX_SECONDS long
const transcodeToWav = async (file) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'void-soundtrack-'))
  const out = path.join(dir, 'audio.wav')
  return ffmpegService.runFfmpeg(['-v', 'error', '-nostdin', '-y', '-i', file, '-t', String(MAX_SECONDS), '-vn', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 'wav', out])
    .then(() => fs.readFile(out), (err) => {
      console.log(`⚠️ ffmpeg could not decode ${path.basename(file)}: ${err.message.split('\n')[0]}`)
      throw new HttpError(415, 'ffmpeg could not decode the audio file')
    })
    .finally(() => fs.rm(dir, { recursive: true, force: true }))
}

const decodeAudio = async (file, bytes) => {
  if (isWav(bytes)) return parseWav(bytes)
  if (!(await ffmpegService.isFfmpegAvailable())) {
    throw new HttpError(415, 'Only WAV audio can be analysed: install ffmpeg to analyse other formats')
  }
  return parseWav(await transcodeToWav(file))
}

// -> { cached, analysis } with the analysis in its serialized (base64) form
const analyzeTrack = async (trackId) => {
  assertSafeId(trackId, 'track id')
  if (!(await libraryService.getTrackById(trackId))) throw new HttpError(404, 'Track not found')
  const audio = await findTrackAudio(trackId)
  if (!audio) throw new HttpError(404, `Track has no audio file (expected data/audio/library/${trackId}.wav)`)
  if (audio.size > MAX_AUDIO_BYTES) throw new HttpError(413, 'Audio file is larger than 256 MiB')

  const bytes = await fs.readFile(audio.file)
  const hash = crypto.createHash('sha256').update(bytes).digest('hex')
  const cacheFile = path.join(CACHE_DIR, `${hash}.json`)
  return withLock(`soundtrack-analysis:${hash}`, async () => {
    const cached = await readJson(cacheFile, null).catch(() => null)
    if (cached?.kind === KIND && cached.version === VERSION) return { cached: true, analysis: cached }
    const { samples, sampleRate } = await decodeAudio(audio.file, bytes)
    const analysis = serialize(analyzeSamples(samples, sampleRate, { maxSeconds: MAX_SECONDS }))
    await writeJsonAtomic(cacheFile, analysis)
    return { cached: false, analysis }
  })
}

module.exports = { analyzeTrack, CACHE_DIR }
