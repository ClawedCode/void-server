// Per-frame metrics, frame-to-frame differences and sequence-level checks for rendered animations.
const { assertFrame, assertFrames, round } = require('./frame')

const HUE_BUCKETS = 36
// A pixel counts as chromatic when it has visible colour: HSV saturation and value above these
const CHROMATIC_SATURATION = 0.2
const CHROMATIC_VALUE = 38
// A hue bucket is "meaningful" when it holds at least this share of the chromatic pixels, and hue
// diversity is 0 unless chromatic pixels make up at least MIN_CHROMATIC_SHARE of the frame
const HUE_BUCKET_SHARE = 0.02
const MIN_CHROMATIC_SHARE = 0.01
const BRIGHT_LUMA = 200
// A pixel has changed when any channel moved by more than this (ignores compression noise)
const CHANGED_PIXEL_DELTA = 10

// Luma on the 0..255 sRGB scale (Rec. 709 weights, integer maths so white is exactly 255)
const lumaAt = (data, i) => (2126 * data[i] + 7152 * data[i + 1] + 722 * data[i + 2]) / 10000

const percentile = (histogram, total, p) => {
  const target = p * total
  let seen = 0
  for (let v = 0; v < histogram.length; v++) {
    seen += histogram[v]
    if (seen >= target) return v
  }
  return histogram.length - 1
}

const hueOf = (r, g, b, max, delta) => {
  const h = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  return h < 0 ? h * 60 + 360 : h * 60
}

const analyzeFrame = (frame) => {
  const { data, width, height } = assertFrame(frame)
  const pixels = width * height
  const histogram = new Uint32Array(256)
  const hues = new Uint32Array(HUE_BUCKETS)
  let sum = 0
  let sumSquares = 0
  let bright = 0
  let saturationSum = 0
  let chromatic = 0
  let hash = 0x811c9dc5

  for (let i = 0; i < data.length; i += 3) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const y = lumaAt(data, i)
    sum += y
    sumSquares += y * y
    histogram[Math.round(y)]++
    if (y >= BRIGHT_LUMA) bright++
    const max = Math.max(r, g, b)
    const delta = max - Math.min(r, g, b)
    const saturation = max ? delta / max : 0
    saturationSum += saturation
    if (saturation >= CHROMATIC_SATURATION && max >= CHROMATIC_VALUE) {
      chromatic++
      hues[Math.floor(hueOf(r, g, b, max, delta) / (360 / HUE_BUCKETS)) % HUE_BUCKETS]++
    }
    // FNV-1a over the pixel bytes: equal hashes mean (almost certainly) identical frames
    hash = Math.imul(hash ^ r, 0x01000193)
    hash = Math.imul(hash ^ g, 0x01000193)
    hash = Math.imul(hash ^ b, 0x01000193)
  }

  const mean = sum / pixels
  const hueDiversity = chromatic < MIN_CHROMATIC_SHARE * pixels
    ? 0
    : hues.filter(count => count >= HUE_BUCKET_SHARE * chromatic).length
  return {
    meanLuminance: round(mean),
    stdDev: round(Math.sqrt(Math.max(0, sumSquares / pixels - mean * mean))),
    p10: percentile(histogram, pixels, 0.1),
    p50: percentile(histogram, pixels, 0.5),
    p99: percentile(histogram, pixels, 0.99),
    brightPixelRatio: round(bright / pixels),
    saturation: round(saturationSum / pixels),
    hueDiversity,
    hash: (hash >>> 0).toString(16).padStart(8, '0')
  }
}

const compareFrames = (a, b) => {
  assertFrame(a)
  assertFrame(b)
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`Frames must be the same size to compare (${a.width}x${a.height} vs ${b.width}x${b.height})`)
  }
  let total = 0
  let changed = 0
  let maxDifference = 0
  for (let i = 0; i < a.data.length; i += 3) {
    const dr = Math.abs(a.data[i] - b.data[i])
    const dg = Math.abs(a.data[i + 1] - b.data[i + 1])
    const db = Math.abs(a.data[i + 2] - b.data[i + 2])
    const max = Math.max(dr, dg, db)
    total += dr + dg + db
    if (max > CHANGED_PIXEL_DELTA) changed++
    if (max > maxDifference) maxDifference = max
  }
  return {
    meanAbsoluteDifference: round(total / a.data.length),
    changedPixelRatio: round(changed / (a.data.length / 3)),
    maxDifference
  }
}

// Thresholds shared with the quality score
const isNearBlack = (stats) => stats.p99 <= 24
const isNearWhite = (stats) => stats.p10 >= 235
// White or one solid colour
const isBlank = (stats) => !isNearBlack(stats) && (isNearWhite(stats) || stats.stdDev < 3)

const LOW_CONTRAST_RANGE = 32
// A transition between two frames is meaningful when at least this share of pixels changed
const MEANINGFUL_CHANGE = 0.002
const MIN_STRONGEST_CHANGE = 3
const SEAM_MEAN_DIFFERENCE = 1
const SEAM_CHANGED_RATIO = 0.01

const median = (values) => {
  const sorted = [...values].sort((x, y) => x - y)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const consecutiveDiffs = (frames) => frames.slice(1).map((frame, i) => compareFrames(frames[i], frame))

const assessFrameSequence = (frames, { requireMotion = true, requireLoopClosure = false } = {}) => {
  assertFrames(frames)
  const stats = frames.map(analyzeFrame)
  const total = frames.length
  const issues = []
  const add = (code, message) => issues.push({ code, message })

  const black = stats.filter(isNearBlack).length
  const blank = stats.filter(isBlank).length
  if (isNearBlack(stats[0]) || black > total / 2) {
    add('black_screen', `${black} of ${total} frames are almost entirely black${isNearBlack(stats[0]) ? ', including the first' : ''}. ` +
      'Check that the scene is lit and in view from the first frame, and that nothing (a fade-in, an unloaded texture or a camera inside an object) hides it.')
  } else if (isBlank(stats[0]) || blank > total / 2) {
    add('blank_screen', `${blank} of ${total} frames are blank (flat white or a single solid colour). ` +
      'Check that the content actually draws: shapes, textures or shader output may be missing, transparent or outside the view.')
  } else if (median(stats.map(s => s.p99 - s.p10)) < LOW_CONTRAST_RANGE) {
    add('low_contrast', 'The darkest and brightest parts of the image are very close in brightness, so it looks washed out or murky. ' +
      'Widen the range between dark and light tones, or add a darker background or brighter highlights.')
  }

  if (requireMotion) {
    const diffs = consecutiveDiffs(frames)
    const meaningful = diffs.filter(d => d.changedPixelRatio >= MEANINGFUL_CHANGE).length
    const strongest = Math.max(0, ...diffs.map(d => d.maxDifference))
    if (meaningful < 2 || strongest < MIN_STRONGEST_CHANGE) {
      add('static_animation', `Only ${meaningful} of ${diffs.length} frame-to-frame steps show visible change. ` +
        'Animate something (position, rotation, colour or a time uniform) and check that the time value actually advances while rendering.')
    }
  }

  if (requireLoopClosure && total >= 2) {
    const seam = compareFrames(frames[0], frames[total - 1])
    if (seam.meanAbsoluteDifference > SEAM_MEAN_DIFFERENCE || seam.changedPixelRatio > SEAM_CHANGED_RATIO) {
      add('loop_seam', `The last frame differs from the first (${Math.round(seam.changedPixelRatio * 100)}% of pixels changed), so the loop will visibly jump. ` +
        'Make the motion periodic over the clip length so the final frame leads straight back into the first.')
    }
  }

  return { passed: issues.length === 0, issues }
}

module.exports = { analyzeFrame, compareFrames, assessFrameSequence, consecutiveDiffs, isNearBlack, isNearWhite }
