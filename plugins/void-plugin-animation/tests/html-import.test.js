// HTML import: a self-contained canvas sketch becomes renderer `canvas` code when it fits the documented
// pattern (render(ctx, info) or draw(t)); anything that loads from the network, or that does not fit,
// is refused with reasons a person can act on.
const test = require('node:test')
const assert = require('node:assert/strict')
const { importHtml, MAX_HTML_BYTES } = require('../server/html-import')
require('./support/core-lib')

const page = (script, { canvas = '<canvas id="art" width="320" height="180"></canvas>', head = '' } = {}) =>
  `<!doctype html><html><head><title>Sketch</title>${head}</head><body>${canvas}<script>${script}</script></body></html>`

const DRAW = `const c = document.getElementById('art')
const g = c.getContext('2d')
function draw (t) {
  g.fillStyle = 'hsl(' + (t * 40) + ', 60%, 50%)'
  g.fillRect(0, 0, c.width, c.height)
}
function loop (ms) { draw(ms / 1000); requestAnimationFrame(loop) }
requestAnimationFrame(loop)`

const refused = (html, pattern) => assert.throws(() => importHtml(html), (err) => {
  assert.equal(err.status, 422)
  assert.ok(Array.isArray(err.reasons) && err.reasons.length > 0)
  if (pattern) assert.match(err.reasons.join('\n'), pattern)
  return true
})

test('a draw(t) sketch is wrapped into render(ctx, info) with its canvas size', () => {
  const out = importHtml(page(DRAW))
  assert.equal(out.pattern, 'draw')
  assert.equal(out.width, 320)
  assert.equal(out.height, 180)
  assert.match(out.code, /function draw \(t\)/)
  assert.match(out.code, /function render \(ctx, info\) \{ draw\(info\.t\) \}\s*$/)
  // The page's own loop is switched off and its canvas id points at the render canvas
  assert.match(out.code, /window\.requestAnimationFrame = function \(\) \{ return 0 \}/)
  assert.match(out.code, /"art"/)
})

test('a render(ctx, info) sketch is kept as it is (behind the same prelude)', () => {
  const out = importHtml(page('function render (ctx, { width, height, t }) { ctx.fillRect(0, 0, width * t, height) }'))
  assert.equal(out.pattern, 'render')
  assert.doesNotMatch(out.code, /draw\(info\.t\)/)
  assert.match(out.code, /function render \(ctx, \{ width, height, t \}\)/)
})

test('arrow-function and multi-script sketches work; styles are dropped with a note', () => {
  const html = `<style>body { margin: 0 }</style><canvas></canvas><script>const k = 2</script><script type="text/javascript">const draw = (t) => k * t</script>`
  const out = importHtml(html)
  assert.equal(out.pattern, 'draw')
  assert.match(out.code, /const k = 2[\s\S]*const draw = \(t\) => k \* t/)
  assert.equal(out.width, 480)
  assert.equal(out.height, 270)
  assert.ok(out.notes.some(n => /style/.test(n)))
  assert.ok(out.notes.some(n => /480x270/.test(n)))
})

test('an oversized canvas is clamped to the renderer limit', () => {
  const out = importHtml(page('function draw (t) {}', { canvas: '<canvas width="4000" height="10"></canvas>' }))
  assert.equal(out.width, 1920)
  assert.equal(out.height, 16)
})

test('anything that loads from the network is refused', () => {
  refused(page('function draw (t) {}', { head: '<script src="https://cdn.example/lib.js"></script>' }), /src/)
  refused(page('function draw (t) {}', { head: '<link rel="stylesheet" href="style.css">' }), /href/)
  refused(page('function draw (t) {}', { head: '<style>@import url(x.css)</style>' }), /url\(/)
  refused(page('fetch("/data.json"); function draw (t) {}'), /fetch/)
  refused(page('const ws = new WebSocket("wss://x"); function draw (t) {}'), /WebSocket/)
  refused(page('const img = new Image(); img.src = "a.png"; function draw (t) {}'), /src/)
  refused(page('import("./mod.js"); function draw (t) {}'), /import/)
  refused(`<canvas></canvas><script type="module">function draw (t) {}</script>`, /module/)
  refused(page('function draw (t) {}', { head: '<iframe></iframe>' }), /iframe/)
})

test('sketches that do not fit the pattern are refused with what to change', () => {
  refused('<p>no canvas here</p><script>function draw (t) {}</script>', /exactly one <canvas>/)
  refused(page('function draw (t) {}', { canvas: '<canvas></canvas><canvas></canvas>' }), /exactly one <canvas>/)
  refused('<canvas></canvas>', /inline <script>/)
  refused(page('function animate () {}'), /render\(ctx, info\) or draw\(t\)/)
  refused(page('function draw (ctx, t) {}'), /draw\(t\) takes one argument/)
  refused(page('window.onload = () => {}; function draw (t) {}'), /top level/)
  refused(page('document.addEventListener("DOMContentLoaded", () => {}); function draw (t) {}'), /top level/)
  refused(page('function draw (t) {}', { canvas: '<canvas></canvas>' }).replace('<body>', '<body onload="init()">'), /onload/)
  refused(page('const c2 = document.createElement("canvas"); function draw (t) {}'), /createElement/)
  refused(page('eval("1"); function draw (t) {}'), /eval/)
})

test('bad input is a 400 and the size limit holds', () => {
  assert.throws(() => importHtml(''), (err) => err.status === 400)
  assert.throws(() => importHtml(42), (err) => err.status === 400)
  assert.throws(() => importHtml('x'.repeat(MAX_HTML_BYTES + 1)), (err) => err.status === 400 && /KB/.test(err.message))
})

test('HTML comments cannot hide or fake a script', () => {
  refused('<canvas></canvas><!-- <script>function draw (t) {}</script> -->', /inline <script>/)
  const out = importHtml(page('function draw (t) {}') + '<!-- <script src="https://x/y.js"></script> -->')
  assert.equal(out.pattern, 'draw')
})
