// Risograph: two ink layers, each a rotated halftone screen whose dot size follows a field of soft
// shapes, multiplied over paper. Params arrive as PARAMS; info.seed picks the layout.
// @use prng@1
// @use easing@1

const PAPER = '#f1ebdd'

// Field in [0, 1]: soft round shapes drifting on slow loops
function inkField (shapes, x, y, t) {
  let v = 0
  for (const s of shapes) {
    const sx = s.x + Math.cos(t * s.speed + s.phase) * s.orbit
    const sy = s.y + Math.sin(t * s.speed * 0.8 + s.phase) * s.orbit
    const d2 = ((x - sx) ** 2 + (y - sy) ** 2) / (s.r * s.r)
    v += Math.exp(-d2 * 1.6)
  }
  return Math.min(1, v)
}

function makeShapes (rand, count, width, height) {
  return Array.from({ length: count }, () => ({
    x: rand.range(0.1, 0.9) * width,
    y: rand.range(0.1, 0.9) * height,
    r: rand.range(0.18, 0.38) * Math.min(width, height),
    orbit: rand.range(0.04, 0.14) * width,
    speed: rand.range(0.6, 1.4),
    phase: rand.range(0, Math.PI * 2)
  }))
}

// One ink: a dot screen at `angle`, offset by (dx, dy), dot area following the field
function halftone (ctx, { width, height, cell, angle, dx, dy, shapes, t, colour }) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const reach = Math.hypot(width, height) / 2 + cell
  ctx.fillStyle = colour
  ctx.beginPath()
  for (let u = -reach; u <= reach; u += cell) {
    for (let v = -reach; v <= reach; v += cell) {
      const x = width / 2 + u * cos - v * sin
      const y = height / 2 + u * sin + v * cos
      if (x < -cell || y < -cell || x > width + cell || y > height + cell) continue
      const tone = inkField(shapes, x, y, t)
      const r = cell * 0.62 * Math.sqrt(easing.inOutSine(tone))
      if (r < 0.35) continue
      ctx.moveTo(x + dx + r, y + dy)
      ctx.arc(x + dx, y + dy, r, 0, Math.PI * 2)
    }
  }
  ctx.fill()
}

function render (ctx, { width, height, t, seed }) {
  const { speed, cell, shapes, misregister, inkHue, grain } = PARAMS
  const rand = createPrng(seed)
  const time = t * speed * 2
  const first = makeShapes(rand, shapes, width, height)
  const second = makeShapes(rand, shapes, width, height)

  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'multiply'

  // The second drum drifts slightly against the first, like a print out of register
  const wobble = easing.pingPong((t * speed) % 1)
  halftone(ctx, { width, height, cell, angle: Math.PI / 12, dx: 0, dy: 0, shapes: first, t: time, colour: `hsl(${(345 + inkHue) % 360}, 85%, 62%)` })
  halftone(ctx, {
    width, height, cell, angle: Math.PI * 5 / 12,
    dx: misregister * (0.6 + 0.4 * wobble), dy: -misregister * 0.5,
    shapes: second, t: time + 2.1, colour: `hsl(${(205 + inkHue) % 360}, 75%, 45%)`
  })

  // Paper grain: fixed speckles (the PRNG restarts every frame, so they stay put)
  ctx.globalCompositeOperation = 'source-over'
  const specks = Math.round(width * height * 0.02 * grain)
  for (let i = 0; i < specks; i++) {
    ctx.fillStyle = rand.next() < 0.5 ? 'rgba(60, 50, 40, 0.18)' : 'rgba(255, 255, 250, 0.35)'
    ctx.fillRect(rand.range(0, width), rand.range(0, height), 1, 1)
  }
}
