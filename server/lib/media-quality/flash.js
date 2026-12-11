// Photosensitive flash detection after WCAG 2.3.1 (Three Flashes or Below Threshold).
//
// Each frame is split into an 8x8 grid. Per cell we keep the mean relative luminance and a red
// measure, and follow each through a zigzag tracker that counts transitions between alternating
// extremes, so a slow ramp that crosses the threshold over several frames still counts. A flash is a
// pair of opposing transitions:
//   general: luminance changes by >= 0.1 and the darker state is below 0.8
//   red:     the red measure, mean of max(0, R - G - B) * 320 in linear light, changes by more than 20
//            and one of the two states is saturated red (R / (R + G + B) >= 0.8 in at least half the
//            cell's pixels)
// A sliding half-open 1-second window fails when cells covering at least 25% of the frame each show
// more than 3 flashes (general or red) in it. Only per-cell summaries are kept, never raw frames.
const { assertDimension, assertFrame, SRGB_TO_LINEAR, LUMA, round } = require('./frame')

const GRID = 8
const LUMINANCE_DELTA = 0.1
const DARK_LIMIT = 0.8
const RED_DELTA = 20
const SATURATED_RED = 0.8
const MAX_FLASHES_PER_SECOND = 3
const AREA_LIMIT = 0.25

const isGeneralTransition = (a, _aRed, b) => Math.abs(a - b) >= LUMINANCE_DELTA && Math.min(a, b) < DARK_LIMIT
const isRedTransition = (a, aSaturated, b, bSaturated) => Math.abs(a - b) > RED_DELTA && (aSaturated || bSaturated)

// Follows one signal; push(value, flag) returns true when a transition completes on this value.
// `extreme` is the furthest value reached since the last transition, in the current direction.
const createTracker = (isTransition) => {
  let direction = 0
  let extreme = null
  let extremeFlag = false
  let low = null
  let high = null

  return (value, flag) => {
    if (direction === 0) {
      // No transition yet: watch the running minimum and maximum until they are far enough apart
      if (low === null) {
        low = { value, flag }
        high = { value, flag }
        return false
      }
      if (value > high.value) high = { value, flag }
      else if (value < low.value) low = { value, flag }
      else return false
      if (!isTransition(low.value, low.flag, high.value, high.flag)) return false
      direction = value === high.value ? 1 : -1
      extreme = value
      extremeFlag = flag
      return true
    }
    if (direction * (value - extreme) >= 0) {
      extreme = value
      extremeFlag = flag
      return false
    }
    if (!isTransition(extreme, extremeFlag, value, flag)) return false
    direction = -direction
    extreme = value
    extremeFlag = flag
    return true
  }
}

const createFlashAnalyzer = ({ width, height, fps } = {}) => {
  assertDimension(width, 'width', GRID)
  assertDimension(height, 'height', GRID)
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`fps must be a positive number (got ${fps})`)

  const cells = GRID * GRID
  const colCell = Uint8Array.from({ length: width }, (_, x) => Math.floor((x * GRID) / width))
  const rowCell = Uint8Array.from({ length: height }, (_, y) => Math.floor((y * GRID) / height) * GRID)
  const cellPixels = new Float64Array(cells)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) cellPixels[rowCell[y] + colCell[x]]++

  const generalTrackers = Array.from({ length: cells }, () => createTracker(isGeneralTransition))
  const redTrackers = Array.from({ length: cells }, () => createTracker(isRedTransition))
  const generalTransitions = Array.from({ length: cells }, () => [])
  const redTransitions = Array.from({ length: cells }, () => [])
  // Summaries of the first second, replayed after the end to check the loop seam
  const firstSecond = []
  const keepFrames = Math.ceil(fps)
  let frameCount = 0
  let finished = false

  const summarize = (data) => {
    const luminance = new Float64Array(cells)
    const red = new Float64Array(cells)
    const saturated = new Float64Array(cells)
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 3) {
        const cell = rowCell[y] + colCell[x]
        const r = SRGB_TO_LINEAR[data[i]]
        const g = SRGB_TO_LINEAR[data[i + 1]]
        const b = SRGB_TO_LINEAR[data[i + 2]]
        luminance[cell] += LUMA[0] * r + LUMA[1] * g + LUMA[2] * b
        if (r > g + b) red[cell] += (r - g - b) * 320
        if (r > 0 && r >= SATURATED_RED * (r + g + b)) saturated[cell]++
      }
    }
    for (let c = 0; c < cells; c++) {
      luminance[c] /= cellPixels[c]
      red[c] /= cellPixels[c]
      saturated[c] = saturated[c] * 2 >= cellPixels[c] ? 1 : 0
    }
    return { luminance, red, saturated }
  }

  const track = (summary, index) => {
    for (let c = 0; c < cells; c++) {
      if (generalTrackers[c](summary.luminance[c], false)) generalTransitions[c].push(index)
      if (redTrackers[c](summary.red[c], summary.saturated[c] === 1)) redTransitions[c].push(index)
    }
  }

  const addFrame = (frame) => {
    if (finished) throw new Error('This flash analyzer has already finished')
    assertFrame(frame)
    if (frame.width !== width || frame.height !== height) {
      throw new Error(`Expected a ${width}x${height} frame (got ${frame.width}x${frame.height})`)
    }
    const summary = summarize(frame.data)
    if (firstSecond.length < keepFrames) firstSecond.push(summary)
    track(summary, frameCount++)
  }

  // Transitions per cell within each window [start, start + fps) frames, two pointers per list
  const windowCounter = (lists) => {
    const lo = new Int32Array(cells)
    const hi = new Int32Array(cells)
    return (start, counts) => {
      for (let c = 0; c < cells; c++) {
        const list = lists[c]
        while (lo[c] < list.length && list[lo[c]] < start) lo[c]++
        while (hi[c] < list.length && list[hi[c]] < start + fps) hi[c]++
        counts[c] = hi[c] - lo[c]
      }
    }
  }

  const finish = ({ loop = true } = {}) => {
    if (finished) throw new Error('This flash analyzer has already finished')
    if (frameCount < 2) throw new Error(`Flash analysis needs at least 2 frames (got ${frameCount})`)
    finished = true
    if (loop) {
      for (let k = 0; k < keepFrames; k++) track(firstSecond[k % firstSecond.length], frameCount + k)
    }

    const countGeneral = windowCounter(generalTransitions)
    const countRed = windowCounter(redTransitions)
    const general = new Int32Array(cells)
    const red = new Int32Array(cells)
    const totalPixels = width * height
    let maxGeneral = 0
    let maxRed = 0
    let worst = null

    for (let start = 0; start < frameCount; start++) {
      countGeneral(start, general)
      countRed(start, red)
      let area = 0
      let peak = 0
      for (let c = 0; c < cells; c++) {
        const generalFlashes = general[c] / 2
        const redFlashes = red[c] / 2
        if (generalFlashes > MAX_FLASHES_PER_SECOND || redFlashes > MAX_FLASHES_PER_SECOND) area += cellPixels[c]
        peak = Math.max(peak, generalFlashes, redFlashes)
        maxGeneral = Math.max(maxGeneral, generalFlashes)
        maxRed = Math.max(maxRed, redFlashes)
      }
      const ratio = area / totalPixels
      if (peak > 0 && (!worst || ratio > worst.ratio || (ratio === worst.ratio && peak > worst.peak))) {
        worst = { start, ratio, peak }
      }
    }

    const flashingAreaRatio = worst ? worst.ratio : 0
    return {
      passed: flashingAreaRatio < AREA_LIMIT,
      maxFlashesPerSecond: maxGeneral,
      maxRedFlashesPerSecond: maxRed,
      worstWindow: worst ? { startSec: round(worst.start / fps), endSec: round(worst.start / fps + 1) } : null,
      flashingAreaRatio,
      decodedFrames: frameCount,
      fps
    }
  }

  return { addFrame, finish }
}

module.exports = { createFlashAnalyzer }
