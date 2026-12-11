// Watercolour: each wash is a deformed polygon drawn many times at low opacity, each copy deformed a
// little differently, so edges pool and soften like pigment. Params arrive as PARAMS.
// @use prng@1
// @use easing@1

// Recursive midpoint displacement: splits every edge and pushes the new point out or in. `crawl`
// (a phase that grows with time) breathes each push in and out, so the edges creep.
function deform (rand, points, depth, amount, crawl) {
  let poly = points
  for (let d = 0; d < depth; d++) {
    const next = []
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]
      const b = poly[(i + 1) % poly.length]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      const push = rand.gaussian() * len * amount * a.v * (1 + 0.4 * Math.sin(crawl + i * 1.7 + d))
      const angle = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2
      next.push(a, { x: (a.x + b.x) / 2 + Math.cos(angle) * push, y: (a.y + b.y) / 2 + Math.sin(angle) * push, v: (a.v + b.v) / 2 })
    }
    poly = next
  }
  return poly
}

function basePolygon (rand, cx, cy, radius, sides) {
  return Array.from({ length: sides }, (_, i) => {
    const angle = (i / sides) * Math.PI * 2
    return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius, v: rand.range(0.6, 1.4) }
  })
}

function tracePolygon (ctx, poly) {
  ctx.beginPath()
  ctx.moveTo(poly[0].x, poly[0].y)
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y)
  ctx.closePath()
}

function render (ctx, { width, height, t, seed }) {
  const { speed, blobs, size, wetness, layers, hue } = PARAMS
  const rand = createPrng(seed)

  // Paper with a faint fibre texture
  ctx.fillStyle = 'hsl(40, 30%, 86%)'
  ctx.fillRect(0, 0, width, height)
  for (let i = 0; i < width * height * 0.01; i++) {
    ctx.fillStyle = `rgba(120, 100, 80, ${rand.range(0.03, 0.08)})`
    ctx.fillRect(rand.range(0, width), rand.range(0, height), rand.range(1, 3), 1)
  }

  ctx.globalCompositeOperation = 'multiply'
  const unit = Math.min(width, height)
  for (let b = 0; b < blobs; b++) {
    const phase = rand.range(0, 1)
    // Each wash swells and recedes on its own loop: the bleed
    const swell = 0.8 + 0.35 * easing.pingPong((t * speed * 0.5 + phase) % 1)
    const cx = rand.range(0.1, 0.9) * width + Math.sin(t * speed + phase * 6) * unit * 0.1
    const cy = rand.range(0.15, 0.85) * height + Math.cos(t * speed * 0.7 + phase * 6) * unit * 0.07
    const radius = unit * size * rand.range(0.7, 1.3) * swell
    const h = (hue + rand.range(-60, 60) + 360) % 360
    const crawl = t * speed * 4 + phase * 10
    const base = deform(rand, basePolygon(rand, cx, cy, radius, 10), 2, wetness * 0.6, crawl)
    ctx.fillStyle = `hsla(${h}, 70%, 48%, ${(0.9 / layers).toFixed(3)})`
    for (let l = 0; l < layers; l++) {
      tracePolygon(ctx, deform(rand, base, 3, wetness * 0.35, crawl + l))
      ctx.fill()
    }
  }
  ctx.globalCompositeOperation = 'source-over'
}
