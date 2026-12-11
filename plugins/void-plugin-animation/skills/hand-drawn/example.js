// Hand-drawn: circles, squares and triangles traced as jittered polylines, two passes each, with
// loose hatching. The jitter is reseeded `boil` times a second so the lines "boil" like a pencil
// animation, while the layout comes from info.seed and stays put. Params arrive as PARAMS.
// @use prng@1
// @use easing@1

const INKS = ['#2b3a55', '#b5482f', '#2f7a5b', '#c08a1e', '#6a4c93']

// A wobbly stroke through the points: each segment is split and its points jittered
function sketchLine (ctx, jitter, points, wobble, closed) {
  const pts = closed ? [...points, points[0]] : points
  ctx.beginPath()
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const steps = Math.max(2, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 8))
    for (let s = 0; s <= steps; s++) {
      const k = s / steps
      const x = a.x + (b.x - a.x) * k + jitter.gaussian() * wobble * 0.5
      const y = a.y + (b.y - a.y) * k + jitter.gaussian() * wobble * 0.5
      if (i === 0 && s === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
  }
  ctx.stroke()
}

function outline (shape, cx, cy, r, rotation) {
  const sides = shape === 'circle' ? 28 : shape === 'square' ? 4 : 3
  return Array.from({ length: sides }, (_, i) => {
    const angle = rotation + (i / sides) * Math.PI * 2
    return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r }
  })
}

// Parallel strokes across the shape's bounding circle, kept roughly inside it
function hatchShape (ctx, jitter, cx, cy, r, angle, density, wobble) {
  const gap = 6 + (1 - density) * 10
  for (let d = -r + gap / 2; d < r; d += gap) {
    const half = Math.sqrt(r * r - d * d) * 0.8
    const nx = Math.cos(angle + Math.PI / 2) * d
    const ny = Math.sin(angle + Math.PI / 2) * d
    sketchLine(ctx, jitter, [
      { x: cx + nx - Math.cos(angle) * half, y: cy + ny - Math.sin(angle) * half },
      { x: cx + nx + Math.cos(angle) * half, y: cy + ny + Math.sin(angle) * half }
    ], wobble * 0.7, false)
  }
}

function render (ctx, { width, height, t, seed }) {
  const { speed, shapes, size, wobble, boil, hatch } = PARAMS
  const layout = createPrng(seed)
  // A new jitter seed `boil` times a second
  const jitter = createPrng(seed * 31 + Math.floor(t * boil))

  ctx.fillStyle = 'hsl(38, 38%, 76%)'
  ctx.fillRect(0, 0, width, height)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  const unit = Math.min(width, height)
  for (let i = 0; i < shapes; i++) {
    const kind = layout.pick(['circle', 'square', 'triangle'])
    const ink = INKS[i % INKS.length]
    const phase = layout.range(0, Math.PI * 2)
    const cx = layout.range(0.12, 0.88) * width + Math.sin(t * speed + phase) * unit * 0.05
    const cy = layout.range(0.15, 0.85) * height + Math.cos(t * speed * 0.8 + phase) * unit * 0.04
    const r = unit * size * layout.range(0.7, 1.3) * (0.92 + 0.08 * easing.pingPong((t * speed * 0.5 + phase) % 1))
    const rotation = layout.range(0, Math.PI * 2) + t * speed * 0.3
    const points = outline(kind, cx, cy, r, rotation)

    ctx.strokeStyle = ink
    ctx.fillStyle = ink
    // A loose wash of the ink under the lines, like a coloured-pencil fill
    ctx.globalAlpha = 0.35
    ctx.beginPath()
    points.forEach((p, k) => (k ? ctx.lineTo : ctx.moveTo).call(ctx, p.x + jitter.gaussian() * wobble, p.y + jitter.gaussian() * wobble))
    ctx.fill()
    if (hatch > 0) {
      ctx.globalAlpha = 0.7
      ctx.lineWidth = 1.4
      hatchShape(ctx, jitter, cx, cy, r * (kind === 'circle' ? 1 : 0.6), layout.range(0, Math.PI), hatch, wobble)
    }
    ctx.globalAlpha = 0.95
    ctx.lineWidth = 2.6
    // Two passes, like going over a line twice
    sketchLine(ctx, jitter, points, wobble, true)
    ctx.lineWidth = 1.4
    sketchLine(ctx, jitter, points, wobble * 1.4, true)
  }
  ctx.globalAlpha = 1
}
