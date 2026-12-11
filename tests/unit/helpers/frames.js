// Synthetic RGB24 frames ({ width, height, data }) for the media quality tests.
const fromFn = (width, height, pixel) => {
  const data = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      const i = (y * width + x) * 3
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
    }
  }
  return { width, height, data }
}

const solid = (width, height, rgb) => fromFn(width, height, () => rgb)

// Grey level whose sRGB-linearised value is the given relative luminance (0..1)
const greyForLuminance = (lum) => {
  const s = lum <= 0.0031308 ? lum * 12.92 : 1.055 * Math.pow(lum, 1 / 2.4) - 0.055
  const v = Math.round(s * 255)
  return [v, v, v]
}

const hsvToRgb = (h, s, v) => {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return [r, g, b].map(n => Math.round((n + m) * 255))
}

// Full hue sweep left to right, brightness falling top to bottom: colourful and contrasty
const rainbow = (width, height, shift = 0) =>
  fromFn(width, height, (x, y) => hsvToRgb((((x + shift) % width) / width) * 360, 0.9, 1 - 0.8 * (y / height)))

// A square of `color` at (sx, sy) over a background frame
const withSquare = (frame, sx, sy, size, color) => {
  const data = Buffer.from(frame.data)
  for (let y = sy; y < Math.min(frame.height, sy + size); y++) {
    for (let x = sx; x < Math.min(frame.width, sx + size); x++) {
      const i = (y * frame.width + x) * 3
      data[i] = color[0]
      data[i + 1] = color[1]
      data[i + 2] = color[2]
    }
  }
  return { ...frame, data }
}

module.exports = { fromFn, solid, greyForLuminance, rainbow, withSquare }
