// Checks of a rendered track, on the Float32 channel data before it is quantised to 16-bit: silence (all,
// most, or a long lead-in or tail), clipping, DC offset, NaN/Infinity samples, and errors the code raised
// while rendering. -> { ok, issues: [{ code, message }], stats }. Levels are dB relative to full scale
// (null for silence). loudnessDb is a BS.1770-style gated loudness without the K-weighting filter: a
// LUFS-like estimate, not a measurement.
const THRESHOLDS = Object.freeze({
  silenceDbfs: -60, // a 50 ms window quieter than this (RMS over channels) is silent
  mostlySilentFraction: 0.5,
  edgeSilenceSec: 2, // leading or trailing silence longer than this
  clipLevel: 0.999,
  clippedFraction: 0.001,
  dcOffset: 0.01
})
const WINDOW_SEC = 0.05
const BLOCK_SEC = 0.4
const ABSOLUTE_GATE_DB = -70

const toDb = (power) => (power > 0 ? 10 * Math.log10(power) : null)
const round = (value, places = 2) => (value === null ? null : Number(value.toFixed(places)))
const seconds = (value) => `${round(value, 1)} s`

const checkRenderedAudio = (channelData, sampleRate, { pageErrors = [] } = {}) => {
  const channels = channelData.length
  const length = channelData[0].length
  const silenceAmplitude = 10 ** (THRESHOLDS.silenceDbfs / 20)
  const windowSize = Math.max(1, Math.round(WINDOW_SEC * sampleRate))
  const blockSize = Math.max(1, Math.round(BLOCK_SEC * sampleRate))

  let peak = 0
  let sumSquares = 0
  let clipped = 0
  let nonFinite = 0
  let first = -1
  let last = -1
  const sums = new Float64Array(channels)
  const windowPower = new Float64Array(Math.ceil(length / windowSize))
  const blockPower = new Float64Array(Math.ceil(length / blockSize)) // summed over channels, per BS.1770

  for (let c = 0; c < channels; c++) {
    const data = channelData[c]
    for (let i = 0; i < length; i++) {
      const x = data[i]
      if (!Number.isFinite(x)) { nonFinite++; continue }
      const mag = Math.abs(x)
      const power = x * x
      sums[c] += x
      sumSquares += power
      windowPower[Math.floor(i / windowSize)] += power
      blockPower[Math.floor(i / blockSize)] += power
      if (mag > peak) peak = mag
      if (mag >= THRESHOLDS.clipLevel) clipped++
      if (mag > silenceAmplitude) {
        if (first < 0 || i < first) first = i
        if (i > last) last = i
      }
    }
  }

  const samples = length * channels
  const meanPower = samples ? sumSquares / samples : 0
  const windowFloor = 10 ** (THRESHOLDS.silenceDbfs / 10)
  let silentWindows = 0
  windowPower.forEach((sum, w) => {
    const size = Math.min(windowSize, length - w * windowSize)
    if (sum / (size * channels) < windowFloor) silentWindows++
  })

  // Gated loudness: 400 ms blocks, an absolute gate at -70, then a relative gate 10 dB under the gated mean
  const blocks = Array.from(blockPower, (sum, b) => sum / Math.min(blockSize, length - b * blockSize))
  const loudness = (power) => -0.691 + 10 * Math.log10(power)
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length
  const absolute = blocks.filter(p => p > 0 && loudness(p) > ABSOLUTE_GATE_DB)
  const relativeGate = absolute.length ? loudness(mean(absolute)) - 10 : null
  const gated = absolute.filter(p => loudness(p) > relativeGate)
  // The channel mean furthest from zero
  const dcOffset = Array.from(sums, (sum) => sum / length).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0)

  const silent = last < 0
  const stats = {
    durationSec: round(length / sampleRate, 3),
    sampleRate,
    channels,
    peakDbfs: silent ? null : round(toDb(peak * peak)),
    rmsDbfs: silent ? null : round(toDb(meanPower)),
    loudnessDb: silent || !gated.length ? null : round(loudness(mean(gated))),
    clippedFraction: round(samples ? clipped / samples : 0, 6),
    dcOffset: round(dcOffset, 4),
    silentFraction: round(windowPower.length ? silentWindows / windowPower.length : 1, 3),
    leadingSilenceSec: silent ? round(length / sampleRate, 3) : round(first / sampleRate, 3),
    trailingSilenceSec: silent ? round(length / sampleRate, 3) : round((length - 1 - last) / sampleRate, 3),
    nonFiniteSamples: nonFinite
  }

  const issues = []
  const add = (code, message) => issues.push({ code, message })
  if (silent) {
    add('silent', 'The render is silent: nothing rose above -60 dBFS. Check that instruments reach .toDestination() and that notes are scheduled inside the duration.')
  } else {
    if (stats.silentFraction > THRESHOLDS.mostlySilentFraction) {
      add('mostly-silent', `${Math.round(stats.silentFraction * 100)}% of the render is silent (under ${THRESHOLDS.silenceDbfs} dBFS)`)
    }
    if (stats.leadingSilenceSec > THRESHOLDS.edgeSilenceSec) add('leading-silence', `The render starts with ${seconds(stats.leadingSilenceSec)} of silence`)
    if (stats.trailingSilenceSec > THRESHOLDS.edgeSilenceSec) add('trailing-silence', `The render ends with ${seconds(stats.trailingSilenceSec)} of silence: the duration may be longer than the music`)
  }
  if (clipped / samples > THRESHOLDS.clippedFraction) {
    add('clipping', `${round((clipped / samples) * 100, 2)}% of samples are at full scale (clipped); turn the mix down`)
  }
  if (Math.abs(dcOffset) > THRESHOLDS.dcOffset) add('dc-offset', `DC offset of ${round(dcOffset, 3)} (the waveform is not centred on zero)`)
  if (nonFinite) add('invalid-samples', `${nonFinite} sample(s) are NaN or infinite (written as silence)`)
  for (const err of pageErrors) add('script-error', `The code raised an error while rendering${err.line ? ` on line ${err.line}` : ''}: ${err.message}`)

  return { ok: issues.length === 0, issues, stats }
}

module.exports = { checkRenderedAudio, THRESHOLDS }
