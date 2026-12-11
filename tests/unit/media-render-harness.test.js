// Harness pages and GLSL wrapping, checked structurally (no snapshots).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  buildHarnessHtml, buildFragmentShader, mapShaderLog, loadThreeModules
} = require('../../server/lib/media-render/harness')

const params = (kind, code, extra = {}) => ({ kind, code, width: 48, height: 32, fps: 12, seed: 5, ...extra })

const scriptTags = (html) => html.match(/<script\b/gi) || []
const jsonBlock = (html, id) => {
  const match = new RegExp(`<script type="application/json" id="${id}">([^<]*)</script>`).exec(html)
  assert.ok(match, `no ${id} block`)
  return JSON.parse(match[1])
}

test('canvas harness: sized canvas, config, code as inert JSON and no remote URLs', () => {
  const code = 'function render(ctx, { t }) { ctx.fillRect(0, 0, t, t) }'
  const html = buildHarnessHtml(params('canvas', code))
  assert.match(html, /^<!doctype html>/i)
  assert.match(html, /<canvas id="stage" width="48" height="32"><\/canvas>/)
  assert.deepEqual(jsonBlock(html, 'render-config'), { kind: 'canvas', width: 48, height: 32, fps: 12, seed: 5 })
  assert.equal(jsonBlock(html, 'render-code'), code)
  assert.doesNotMatch(html, /https?:|file:|ws:/)
  // The virtual clock is installed before anything else runs
  assert.ok(html.indexOf('installVirtualTime(window') < html.indexOf('runHarness('))
})

test('the page forbids network access with a content security policy', () => {
  const html = buildHarnessHtml(params('canvas', 'function render() {}'))
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)
  assert.ok(csp)
  assert.match(csp[1], /default-src 'none'/)
  assert.match(csp[1], /worker-src 'none'/)
  assert.doesNotMatch(csp[1], /connect-src/)
  assert.doesNotMatch(csp[1], /https?:/)
})

test('user code cannot close the script element it is embedded in', () => {
  const code = 'const s = "</script><script>window.pwned = 1</script>"; function render() {} <!-- x'
  const html = buildHarnessHtml(params('canvas', code))
  const clean = buildHarnessHtml(params('canvas', 'function render() {}'))
  assert.equal(scriptTags(html).length, scriptTags(clean).length)
  assert.equal(jsonBlock(html, 'render-code'), code)
  assert.equal((html.match(/\u2028/g) || []).length, 0)
})

test('glsl harness carries the wrapped fragment shader', () => {
  const code = 'void mainImage(out vec4 c, in vec2 p) { c = vec4(p / iResolution.xy, 0.5 + 0.5 * sin(iTime), 1.0); }'
  const html = buildHarnessHtml(params('glsl', code))
  const shader = jsonBlock(html, 'render-code')
  assert.equal(shader.version, '300')
  assert.match(shader.source, /^#version 300 es\n/)
  assert.ok(shader.source.includes(code))
  assert.equal(jsonBlock(html, 'render-config').kind, 'glsl')
})

test('three harness maps three.js to inline data: modules through an import map', () => {
  const three = { version: '0.0.1', modules: { three: 'import { A } from "three-build/core.js"; export { A }', 'three-build/core.js': 'export const A = 1' } }
  const html = buildHarnessHtml(params('three', 'function setup() {}'), { three })
  const map = /<script type="importmap">([^<]+)<\/script>/.exec(html)
  assert.ok(map)
  const { imports } = JSON.parse(map[1])
  assert.deepEqual(Object.keys(imports).sort(), ['three', 'three-build/core.js'])
  for (const url of Object.values(imports)) assert.match(url, /^data:text\/javascript;base64,/)
  const decoded = Buffer.from(imports['three-build/core.js'].split(',')[1], 'base64').toString()
  assert.equal(decoded, 'export const A = 1')
  assert.throws(() => buildHarnessHtml(params('three', 'x')), /three/)
})

test('loadThreeModules inlines the installed module build and rewrites its relative imports', () => {
  const three = loadThreeModules()
  if (!three) return
  assert.ok(three.modules.three.length > 1000)
  for (const source of Object.values(three.modules)) assert.doesNotMatch(source, /from\s*["']\.\//)
  for (const name of Object.keys(three.modules).filter(n => n !== 'three')) {
    assert.ok(three.modules.three.includes(`"${name}"`), `three imports ${name}`)
  }
})

test('loadThreeModules returns null when three is not installed', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'no-three-'))
  try {
    assert.equal(loadThreeModules({ paths: [empty] }), null)
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
  }
})

test('mainImage shaders get a WebGL2 wrapper and every standard uniform', () => {
  const shader = buildFragmentShader('void mainImage(out vec4 o, in vec2 p) { o = vec4(1.0); }')
  assert.equal(shader.version, '300')
  for (const name of ['iResolution', 'iTime', 'iFrame', 'u_resolution', 'u_time']) {
    assert.match(shader.source, new RegExp(`uniform \\w+ ${name};`))
  }
  assert.match(shader.source, /void main\(\)\s*\{[^}]*mainImage\(/)
})

test('plain main() shaders keep their own version and declarations', () => {
  const es1 = buildFragmentShader([
    'uniform vec2 u_resolution;',
    'void main() { gl_FragColor = vec4(gl_FragCoord.xy / u_resolution, sin(u_time), 1.0); }'
  ].join('\n'))
  assert.equal(es1.version, '100')
  assert.doesNotMatch(es1.source, /#version/)
  assert.equal(es1.source.match(/uniform vec2 u_resolution;/g).length, 1)
  assert.match(es1.source, /uniform float u_time;/)
  assert.doesNotMatch(es1.source, /iResolution/)

  const es3 = buildFragmentShader('#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(iTime); }')
  assert.equal(es3.version, '300')
  assert.match(es3.source, /^#version 300 es\n/)
  assert.equal(es3.source.match(/#version/g).length, 1)
  assert.match(es3.source, /uniform float iTime;/)
})

test('compile errors map back to the line of the user code', () => {
  for (const code of [
    'void mainImage(out vec4 o, in vec2 p) {\n  o = vec4(1.0);\n  o.x = missing;\n}',
    '#version 300 es\nprecision highp float;\nout vec4 c; void main() { c = missing; }',
    'void main() {\n\n  gl_FragColor = missing;\n}'
  ]) {
    const shader = buildFragmentShader(code)
    const userLine = code.split('\n').findIndex(l => l.includes('missing')) + 1
    const compiled = shader.source.split('\n').findIndex(l => l.includes('missing')) + 1
    const log = `ERROR: 0:${compiled}: 'missing' : undeclared identifier\nERROR: 0:1: 'x' : prelude problem\n`
    assert.deepEqual(mapShaderLog(log, shader), [
      { line: userLine, message: "'missing' : undeclared identifier" },
      { line: null, message: "'x' : prelude problem" }
    ])
  }
  assert.deepEqual(mapShaderLog('something odd', buildFragmentShader('void main() {}')), [{ line: null, message: 'something odd' }])
})
