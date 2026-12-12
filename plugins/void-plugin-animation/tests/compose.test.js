// Composing render code: params and the seed injected per language, assets expanded, and error lines
// from the renderer mapped back to the skill code, an asset or the generated prelude.
const test = require('node:test')
const assert = require('node:assert/strict')
const { composeCode } = require('../server/compose')
const { loadAssetLibrary } = require('../server/assets')
require('./support/core-lib')

const library = loadAssetLibrary()

test('canvas code gets a frozen PARAMS object first, then the expanded code', () => {
  const { code, mapLine, used } = composeCode({ kind: 'canvas', code: '// @use easing@1\nfunction render (ctx) {\n  ctx.x = PARAMS.speed\n}', params: { speed: 1.5, count: 3 }, seed: 7, library })
  const lines = code.split('\n')
  assert.equal(lines[0], 'const PARAMS = Object.freeze({"speed":1.5,"count":3})')
  assert.deepEqual(used, ['easing@1'])
  assert.deepEqual(mapLine(1), { origin: 'generated', line: null })
  const renderLine = lines.indexOf('function render (ctx) {') + 1
  assert.deepEqual(mapLine(renderLine), { origin: 'code', line: 2 })
  const easingLine = lines.findIndex(l => l.startsWith('const easing')) + 1
  assert.equal(mapLine(easingLine).origin, 'easing@1')
  assert.deepEqual(mapLine(9999), { origin: null, line: null })
  assert.deepEqual(mapLine(null), { origin: null, line: null })
})

test('glsl gets typed consts and SEED after any #version line', () => {
  const source = '#version 300 es\n// @use palette@1\nout vec4 o;\nvoid main() { o = vec4(palette(scale, vec3(0.5), vec3(0.5), vec3(1.0), vec3(0.0)), 1.0); }'
  const { code, mapLine } = composeCode({ kind: 'glsl', code: source, params: { scale: 2, octaves: 4, tilt: -0.25 }, seed: 70000, library, types: { scale: 'float', octaves: 'int', tilt: 'float' } })
  const lines = code.split('\n')
  assert.equal(lines[0], '#version 300 es')
  assert.deepEqual(lines.slice(1, 5), ['const float scale = 2.0;', 'const int octaves = 4;', 'const float tilt = -0.25;', 'const float SEED = 4464.0;'])
  assert.deepEqual(mapLine(1), { origin: 'code', line: 1 })
  assert.deepEqual(mapLine(3), { origin: 'generated', line: null })
  assert.deepEqual(mapLine(lines.indexOf('out vec4 o;') + 1), { origin: 'code', line: 3 })
})

test('glsl without #version starts with the consts', () => {
  const { code } = composeCode({ kind: 'glsl', code: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(speed); }', params: { speed: 0.5 }, seed: 1, library })
  assert.equal(code.split('\n')[0], 'const float speed = 0.5;')
})

test('asset errors pass through as 422s', () => {
  assert.throws(() => composeCode({ kind: 'canvas', code: '// @use noise@1\nfunction render () {}', params: {}, seed: 1, library }), (err) => err.status === 422)
})
