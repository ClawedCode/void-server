// Frames are raw RGB24: { width, height, data } with data holding width * height * 3 bytes, row by row.

const assertDimension = (value, label, min = 1) => {
  if (!Number.isInteger(value) || value < min) throw new Error(`Frame ${label} must be an integer of at least ${min} (got ${value})`)
}

const assertFrame = (frame) => {
  if (!frame || typeof frame !== 'object') throw new Error('Expected a frame { width, height, data }')
  assertDimension(frame.width, 'width')
  assertDimension(frame.height, 'height')
  const expected = frame.width * frame.height * 3
  if (!frame.data || frame.data.length !== expected) {
    throw new Error(`A ${frame.width}x${frame.height} RGB24 frame needs ${expected} bytes (got ${frame.data ? frame.data.length : 0})`)
  }
  return frame
}

const assertFrames = (frames) => {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error('Expected at least one frame')
  frames.forEach(assertFrame)
  return frames
}

// sRGB byte -> linear light (0..1), as in the WCAG relative luminance definition
const SRGB_TO_LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
  const s = v / 255
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
})

const LUMA = [0.2126, 0.7152, 0.0722]

// Three decimals: enough for ratios and levels, short in JSON
const round = (n) => Math.round(n * 1000) / 1000

module.exports = { assertDimension, assertFrame, assertFrames, SRGB_TO_LINEAR, LUMA, round }
