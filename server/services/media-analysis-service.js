// Media analysis (docs/MEDIA.md, Analysis): asks a vision-capable AI preset one question about a video
// or a still image under data/. A video gives N frames sampled evenly (skipping the first and last 2%),
// downscaled to at most 768 px and labelled with their timestamps, plus a text summary of its soundtrack
// (extracted to a temporary WAV); a still image is sent as it is and needs no ffmpeg.
//
// Errors, in this order: 400 for bad options, 422 for a named preset that is unknown, disabled or blind,
// 409 NO_VISION_PRESET when no preset can see, 422 for a still too large for an AI image, then 503 when a
// video needs ffmpeg/ffprobe and they are not installed (never downloaded here), 422 for a file ffmpeg
// cannot decode, 503 when the AI call fails. The answer is untrusted model text (cleanAnswer).
const fsp = require('fs').promises
const os = require('os')
const path = require('path')
const { HttpError } = require('../lib/http-error')
const { withLock } = require('../lib/atomic-json')
const { detectInjection } = require('../lib/input-sanitizer')
const { parseWav } = require('../lib/audio/wav')
const { analyzeSamples } = require('../lib/audio/soundtrack-analysis')
const { summarizeSoundtrack } = require('../lib/audio/soundtrack-summary')
const { checkAnalysisOptions, sampleTimes, fitSize, groupFrames, buildAnalysisPrompt, cleanAnswer } = require('../lib/media-analysis')
const { sniffImageType, MAX_IMAGE_BYTES } = require('./ai/images')
const { presetSupportsVision } = require('./ai/vision')
const { ffmpegToolsAvailable } = require('./ffmpeg-service')
const { getPolicyService, revisePrompt } = require('./policy-service')

const STILL_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const MAX_AUDIO_SECONDS = 330
const NO_VISION = 'No AI preset can see images. In Settings › AI, enable a preset with the vision badge (or tick "These models accept images" on one whose models are vision models).'

const readHead = async (file) => {
  const handle = await fsp.open(file, 'r')
  const head = Buffer.alloc(16)
  await handle.read(head, 0, 16, 0).finally(() => handle.close())
  return head
}

function createMediaAnalysis({
  aiProvider = require('./ai-provider'),
  ffmpeg = require('./ffmpeg-service'),
  quality = require('../lib/media-quality'),
  policy = null,
  log = (line) => console.log(line)
} = {}) {
  const policyService = () => policy || getPolicyService()

  // Enabled presets that can see: [{ id, name, chat }], the chat preset first
  const visionPresets = () => {
    const { presets, assignments } = aiProvider.getProviders()
    const chat = assignments?.chat?.preset
    return Object.entries(presets)
      .filter(([, preset]) => preset.enabled && presetSupportsVision(preset))
      .map(([id, preset]) => ({ id, name: preset.name || id, chat: id === chat }))
      .sort((a, b) => (b.chat - a.chat) || a.id.localeCompare(b.id))
  }

  const resolvePreset = (requested) => {
    const usable = visionPresets()
    if (requested) {
      const preset = aiProvider.getPreset(requested)
      if (!preset) throw new HttpError(422, `Unknown AI preset ${requested}`)
      if (!preset.enabled) throw new HttpError(422, `AI preset ${requested} is disabled`)
      if (!usable.some(p => p.id === requested)) throw new HttpError(422, `AI preset ${requested} can't see images; pick one with the vision badge (Settings › AI)`)
      return requested
    }
    if (!usable.length) throw Object.assign(new HttpError(409, NO_VISION), { code: 'NO_VISION_PRESET' })
    return usable[0].id
  }

  const stillInput = async (file) => {
    const { size } = await fsp.stat(file)
    if (size > MAX_IMAGE_BYTES) throw new HttpError(422, `Still images are analysed up to ${MAX_IMAGE_BYTES / (1024 * 1024)} MiB`)
    return {
      media: { kind: 'image' },
      times: [0],
      groups: [[0]],
      images: [{ data: await fsp.readFile(file) }],
      audio: { present: false, summary: 'A still image has no audio.' }
    }
  }

  const audioOf = async (file) => {
    if (!(await quality.hasAudioStream(file))) return { present: false, summary: 'There is no audio track.' }
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'void-analysis-'))
    return quality.extractAudioWav(file, path.join(dir, 'audio.wav'), { maxSeconds: MAX_AUDIO_SECONDS })
      .then(fsp.readFile)
      .then((bytes) => {
        const { samples, sampleRate } = parseWav(bytes)
        return summarizeSoundtrack(analyzeSamples(samples, sampleRate, { maxSeconds: MAX_AUDIO_SECONDS }))
      })
      .finally(() => fsp.rm(dir, { recursive: true, force: true }))
  }

  // Decoding is CPU heavy: one video at a time, later callers wait their turn
  const videoInput = (file, count) => withLock('media-analysis:decode', async () => {
    const info = await quality.probeVideo(file)
    if (!info.duration) throw new HttpError(422, `Could not determine the duration of ${path.basename(file)}`)
    const size = fitSize(info.width, info.height)
    const extracted = await quality.extractFrames(file, sampleTimes(info.duration, count, { fps: info.fps }), size)
    const groups = groupFrames(extracted.length)
    const images = groups.map(group => ({
      data: group.length === 1
        ? quality.encodePng(extracted[group[0]].frame)
        : quality.encodeContactSheet(group.map(i => extracted[i].frame), { columns: group.length })
    }))
    return {
      media: { kind: 'video', durationSec: info.duration, width: info.width, height: info.height },
      times: extracted.map(e => e.t),
      groups,
      images,
      audio: await audioOf(file)
    }
  })

  const generate = async (prompt, options) => {
    const result = await aiProvider.generate(prompt, options)
    if (result?.success) return result.content
    throw Object.assign(new HttpError(503, `AI provider unavailable: ${result?.error || 'unknown error'}`), result?.kind ? { kind: result.kind } : {})
  }

  // file: an existing file, already resolved inside the data directory by the caller.
  // tag: usage-ledger fields ({ feature } or { feature: 'plugin', plugin }); surface: an output-policy surface.
  // -> { frames: [{ t }], audio, answer, preset }
  const analyze = async (file, rawOptions = {}, { tag = { feature: 'media' }, surface = null } = {}) => {
    const options = checkAnalysisOptions(rawOptions)
    const still = STILL_TYPES.has(sniffImageType(await readHead(file)))
    const preset = resolvePreset(options.preset)
    if (!still && !(await ffmpegToolsAvailable(ffmpeg))) {
      throw new HttpError(503, 'Video analysis needs ffmpeg and ffprobe, which were not found. Install ffmpeg (it includes ffprobe) and try again.')
    }
    const input = still ? await stillInput(file) : await videoInput(file, options.frames)
    const { prompt, system } = buildAnalysisPrompt({ question: options.question, ...input })
    let answer = cleanAnswer(await generate(prompt, { preset, images: input.images, systemPrompt: system, ...tag }))
    if (surface && policyService().appliesTo(surface)) {
      answer = cleanAnswer((await policyService().enforce(answer, {
        surface,
        revise: (text, violations) => generate(revisePrompt(text, violations), { preset, ...tag })
      })).text)
    }
    const signals = detectInjection(answer).signals.map(s => s.code)
    log(`🎞️ Analysed ${path.basename(file)}: ${input.times.length} frame(s), audio ${input.audio.present ? 'yes' : 'no'}, preset ${preset}, ${answer.length} chars${signals.length ? `, signals ${signals.join(',')}` : ''}`)
    return { frames: input.times.map(t => ({ t })), audio: input.audio, answer, preset }
  }

  return { analyze, visionPresets }
}

let shared = null
const getMediaAnalysis = () => {
  if (!shared) shared = createMediaAnalysis()
  return shared
}

module.exports = { createMediaAnalysis, getMediaAnalysis }
