// Harness pages for the renderer, built as HTML strings and loaded with page.setContent: no network,
// no files. Each page has one canvas (#stage), the render config and the user code as inert JSON
// blocks, and the page runtime (page-runtime.js) inside one function scope, so none of its names
// can collide with the user's globals. three.js comes from the local install as data: modules.
const fs = require('fs')
const path = require('path')
const { createRandom, installVirtualTime, runHarness } = require('./page-runtime')

const REPO_ROOT = path.join(__dirname, '../../..')

// Uniforms every shader can use; declared for the user when the code uses one without declaring it
const SHADER_UNIFORMS = [
  ['vec3', 'iResolution'], ['float', 'iTime'], ['float', 'iTimeDelta'], ['int', 'iFrame'],
  ['float', 'iFrameRate'], ['vec4', 'iMouse'], ['vec2', 'u_resolution'], ['float', 'u_time']
]

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '')

const isDeclaredUniform = (text, name) =>
  new RegExp(`\\buniform\\s+(?:(?:lowp|mediump|highp)\\s+)?\\w+\\s+(?:\\w+\\s*(?:\\[[^\\]]*\\])?\\s*,\\s*)*${name}\\b`).test(text)

// Wraps fragment shader code for the harness. Shadertoy-style mainImage(out vec4, in vec2) gets
// GLSL ES 3.00 and a main() that calls it; a plain main() keeps its own #version (none means
// GLSL ES 1.00). Precision and any standard uniform the code uses but does not declare are added
// after the #version line. -> { source, version: '100' | '300', headerLines, firstUserLine, userLines }
const buildFragmentShader = (code) => {
  const lines = code.split('\n')
  const first = lines.findIndex(line => line.trim() !== '')
  const versionMatch = first >= 0 ? /^\s*#version\s+(\d+)/.exec(lines[first]) : null
  const text = stripComments(code)
  const shadertoy = /\bmainImage\s*\(/.test(text) && !/\bvoid\s+main\s*\(/.test(text)
  const version = versionMatch ? (versionMatch[1] === '100' ? '100' : '300') : (shadertoy ? '300' : '100')

  const header = []
  if (versionMatch) header.push(lines[first])
  else if (version === '300') header.push('#version 300 es')
  header.push('precision highp float;', 'precision highp int;')
  for (const [type, name] of SHADER_UNIFORMS) {
    if ((shadertoy || new RegExp(`\\b${name}\\b`).test(text)) && !isDeclaredUniform(text, name)) header.push(`uniform ${type} ${name};`)
  }
  const output = version === '300' ? 'voidFragColor' : 'gl_FragColor'
  if (shadertoy && version === '300') header.push(`out vec4 ${output};`)
  const footer = shadertoy
    ? [`void main() { vec4 color = vec4(0.0, 0.0, 0.0, 1.0); mainImage(color, gl_FragCoord.xy); ${output} = vec4(color.rgb, 1.0); }`]
    : []

  const firstUserLine = versionMatch ? first + 2 : 1
  const body = lines.slice(firstUserLine - 1)
  return {
    source: [...header, ...body, ...footer].join('\n'),
    version,
    headerLines: header.length,
    firstUserLine,
    userLines: body.length
  }
}

// Compiler log -> [{ line, message }] with lines counted in the user's code (null for wrapper lines)
const mapShaderLog = (log, shader) => String(log).split('\n').map(l => l.replace(/\0/g, '').trim()).filter(Boolean).map((entry) => {
  const match = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(entry)
  if (!match) return { line: null, message: entry }
  const compiled = Number(match[1])
  const offset = compiled - shader.headerLines
  return { line: offset >= 1 && offset <= shader.userLines ? offset + shader.firstUserLine - 1 : null, message: match[2] }
})

const resolveFrom = (paths) => {
  try {
    return require.resolve('three', { paths })
  } catch {
    return null
  }
}

// The installed three.js module build, with its relative imports (./three.core.min.js) renamed to
// bare "three-build/<file>" specifiers the page's import map resolves. -> { version, modules } | null
const loadThreeModules = ({ paths = [REPO_ROOT, path.join(REPO_ROOT, 'client')] } = {}) => {
  const entry = resolveFrom(paths)
  if (!entry) return null
  const buildDir = path.dirname(entry)
  const main = ['three.module.min.js', 'three.module.js'].find(name => fs.existsSync(path.join(buildDir, name)))
  if (!main) return null
  const modules = {}
  const load = (name, specifier) => {
    if (modules[specifier] !== undefined) return
    modules[specifier] = ''
    modules[specifier] = fs.readFileSync(path.join(buildDir, name), 'utf8')
      .replace(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])\.\/([\w.-]+\.js)\2/g, (whole, lead, quote, file) => {
        load(file, `three-build/${file}`)
        return `${lead}"three-build/${file}"`
      })
  }
  load(main, 'three')
  const pkg = path.join(buildDir, '..', 'package.json')
  const version = fs.existsSync(pkg) ? JSON.parse(fs.readFileSync(pkg, 'utf8')).version : null
  return { version, modules }
}

let threeCache
const loadInstalledThree = () => {
  if (threeCache === undefined) threeCache = loadThreeModules()
  return threeCache
}

// JSON that is safe inside a <script> element: no "<" (so no closing tag) and no line separators
const scriptJson = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

const CSP = "default-src 'none'; script-src 'unsafe-inline' data:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:"

// params: { kind, code, width, height, fps, seed }; three: loadThreeModules() result (kind 'three')
const buildHarnessHtml = ({ kind, code, width, height, fps, seed }, { three = null } = {}) => {
  if (kind === 'three' && !three) throw new Error('three.js modules are required for a three render')
  const config = { kind, width, height, fps, seed }
  const payload = kind === 'glsl' ? buildFragmentShader(code) : code
  const importMap = kind === 'three'
    ? `<script type="importmap">${scriptJson({
        imports: Object.fromEntries(Object.entries(three.modules).map(([name, source]) =>
          [name, `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`]))
      })}</script>`
    : ''
  const start = kind === 'three'
    ? `import('three').then((THREE) => runHarness(config, payload, THREE), (err) => ({ ok: false, error: { message: 'three.js could not be loaded: ' + err.message, line: null, column: null } }))`
    : 'runHarness(config, payload, null)'
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>html,body{margin:0;overflow:hidden}canvas{display:block}</style>
${importMap}
</head><body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<script type="application/json" id="render-config">${scriptJson(config)}</script>
<script type="application/json" id="render-code">${scriptJson(kind === 'glsl' ? { source: payload.source, version: payload.version } : payload)}</script>
<script>
(() => {
${createRandom.toString()}
${installVirtualTime.toString()}
${runHarness.toString()}
const config = JSON.parse(document.getElementById('render-config').textContent)
const payload = JSON.parse(document.getElementById('render-code').textContent)
installVirtualTime(window, config.seed)
window.__harnessReady = ${start}
})()
</script>
</body></html>
`
}

module.exports = { buildHarnessHtml, buildFragmentShader, mapShaderLog, loadThreeModules, loadInstalledThree, scriptJson }
