// Contact sheet: equally sized frames tiled left to right, top to bottom, encoded as one PNG.
const { assertFrames } = require('./frame')
const { encodePng } = require('./png')

const encodeContactSheet = (frames, { columns = Math.ceil(Math.sqrt(frames.length)) } = {}) => {
  assertFrames(frames)
  const { width, height } = frames[0]
  if (frames.some(f => f.width !== width || f.height !== height)) throw new Error('Contact sheet frames must all be the same size')
  if (!Number.isInteger(columns) || columns < 1) throw new Error(`columns must be a positive integer (got ${columns})`)

  const cols = Math.min(columns, frames.length)
  const rows = Math.ceil(frames.length / cols)
  const sheetWidth = cols * width
  const data = Buffer.alloc(sheetWidth * rows * height * 3)
  const stride = width * 3
  frames.forEach((frame, n) => {
    const left = (n % cols) * width
    const top = Math.floor(n / cols) * height
    for (let y = 0; y < height; y++) {
      data.set(frame.data.subarray(y * stride, (y + 1) * stride), ((top + y) * sheetWidth + left) * 3)
    }
  })
  return encodePng({ width: sheetWidth, height: rows * height, data })
}

module.exports = { encodeContactSheet }
