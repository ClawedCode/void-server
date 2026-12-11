// Text-level GLSL checks: entry point, balance, loop cost, unreachable helpers, time use, WebGL1 loops.
const test = require('node:test')
const assert = require('node:assert/strict')
const { checkGlslSource } = require('../../server/lib/media-quality')

const codes = (result) => result.issues.map(i => i.code).sort()
const find = (result, code) => result.issues.find(i => i.code === code)

const GOOD = `
precision mediump float;
uniform float iTime;
uniform vec2 iResolution;

// palette helper
vec3 palette(float t) {
  return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
}

float wave(vec2 p) {
  float v = 0.0;
  for (int i = 0; i < 8; i++) {
    v += sin(p.x * float(i) + iTime);
  }
  return v;
}

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution;
  gl_FragColor = vec4(palette(wave(uv)), 1.0);
}
`

test('a small animated shader is clean', () => {
  assert.deepEqual(checkGlslSource(GOOD), { ok: true, issues: [] })
})

test('mainImage counts as an entry point', () => {
  const src = 'void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(sin(iTime)); }'
  assert.deepEqual(checkGlslSource(src), { ok: true, issues: [] })
})

test('a missing entry point is an error', () => {
  const result = checkGlslSource('float f(float x) { return x * iTime; }')
  assert.equal(result.ok, false)
  assert.equal(find(result, 'missing_entry_point').severity, 'error')
})

test('commented-out code is ignored', () => {
  const src = '/* void main() { */\n// void main() {\nfloat f() { return iTime; }'
  const result = checkGlslSource(src)
  assert.ok(find(result, 'missing_entry_point'))
  assert.ok(!find(result, 'unbalanced_braces'))
})

test('unbalanced braces and parentheses are errors with a line number', () => {
  const braces = checkGlslSource('void main() {\n  gl_FragColor = vec4(iTime);\n')
  assert.equal(braces.ok, false)
  assert.equal(find(braces, 'unbalanced_braces').line, 1)

  const extra = checkGlslSource('void main() {\n  gl_FragColor = vec4(iTime);\n}\n}')
  assert.equal(find(extra, 'unbalanced_braces').line, 4)

  const parens = checkGlslSource('void main() {\n  gl_FragColor = vec4(sin(iTime);\n}')
  assert.equal(find(parens, 'unbalanced_parens').severity, 'error')
  assert.equal(find(parens, 'unbalanced_parens').line, 2)
})

test('nested literal loops whose product is huge are flagged', () => {
  const src = `
void main() {
  float v = 0.0;
  for (int i = 0; i < 200; i++) {
    for (int j = 0; j < 100; j++) {
      v += sin(float(i * j) + iTime);
    }
  }
  gl_FragColor = vec4(v);
}`
  const issue = find(checkGlslSource(src), 'expensive_loops')
  assert.ok(issue)
  assert.equal(issue.severity, 'warning')
  assert.match(issue.message, /20,000/)
  assert.equal(issue.line, 4)
})

test('loop cost follows calls into helpers and #define / const bounds', () => {
  const src = `
#define STEPS 128
const int OCTAVES = 100;
float noise(vec2 p) {
  float n = 0.0;
  for (int o = 0; o < OCTAVES; ++o) { n += sin(p.x * float(o)); }
  return n;
}
void main() {
  float d = 0.0;
  for (int i = 0; i < STEPS; i += 1) { d += noise(vec2(d, iTime)); }
  gl_FragColor = vec4(d);
}`
  const result = checkGlslSource(src)
  const issue = find(result, 'expensive_loops')
  assert.ok(issue, JSON.stringify(result))
  assert.match(issue.message, /12,800/)
  assert.ok(!find(result, 'dynamic_loop_bound'))
})

test('a small loop calling a small loop is fine', () => {
  const src = `
float f(float x) { for (int i = 0; i < 10; i++) { x += 1.0; } return x; }
void main() { float v = 0.0; for (int i = 0; i < 10; i++) { v += f(iTime); } gl_FragColor = vec4(v); }`
  assert.deepEqual(checkGlslSource(src), { ok: true, issues: [] })
})

test('helpers never reachable from main are warned about', () => {
  const src = `
float used(float x) { return x * 2.0; }
float chained(float x) { return used(x); }
float orphan(float x) { return x; }
float orphanCaller(float x) { return orphan(x); }
void main() { gl_FragColor = vec4(chained(iTime)); }`
  const result = checkGlslSource(src)
  const unreachable = result.issues.filter(i => i.code === 'unreachable_function')
  assert.deepEqual(unreachable.map(i => i.message.match(/`(\w+)`/)[1]).sort(), ['orphan', 'orphanCaller'])
  assert.equal(unreachable[0].severity, 'warning')
  assert.equal(result.ok, true)
})

test('a shader that never reads a time uniform is a static-shader warning', () => {
  const result = checkGlslSource('void main() { gl_FragColor = vec4(1.0); }')
  assert.deepEqual(codes(result), ['no_time_uniform'])
  assert.equal(result.ok, true)
  for (const name of ['u_time', 'uTime', 'time', 'iGlobalTime']) {
    assert.deepEqual(codes(checkGlslSource(`uniform float ${name};\nvoid main() { gl_FragColor = vec4(${name}); }`)), [])
  }
})

test('dynamic loop bounds and while loops are WebGL1 warnings', () => {
  const src = `
uniform int count;
void main() {
  float v = 0.0;
  for (int i = 0; i < count; i++) { v += 1.0; }
  while (v < 10.0) { v += iTime; }
  gl_FragColor = vec4(v);
}`
  const result = checkGlslSource(src)
  assert.deepEqual(codes(result), ['dynamic_loop_bound', 'while_loop'])
  assert.equal(find(result, 'dynamic_loop_bound').line, 5)
  assert.equal(find(result, 'while_loop').line, 6)
  assert.equal(result.ok, true)
})

test('non-string input is refused', () => {
  assert.throws(() => checkGlslSource(null), /string/)
})
