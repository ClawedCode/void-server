// HTML import: turns a self-contained canvas sketch (one <canvas>, inline classic scripts) into code
// for the renderer's `canvas` kind. Two patterns are accepted:
//   - the scripts define render(ctx, info): used as they are (the renderer's own contract);
//   - the scripts define draw(t), t in seconds: a render(ctx, info) that calls draw(info.t) is added.
// A short prelude turns off the page's own requestAnimationFrame loop (frames come from render),
// keeps the canvas at the render size, and points the sketch's canvas id at the render canvas.
// Nothing may load from the network: src/href attributes, url(), fetch, sockets, workers, dynamic
// import and module scripts are refused, as are patterns the renderer cannot run (load handlers,
// extra canvases, eval). Every problem found is listed in err.reasons.
const { bad, unprocessable } = require('./errors')

const MAX_HTML_BYTES = 200 * 1024
const DEFAULT_SIZE = { width: 480, height: 270 }
const SIZE_LIMITS = { min: 16, max: 1920 }
const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
const CLASSIC_TYPES = ['', 'text/javascript', 'application/javascript']
const BLOCKED_TAGS = ['iframe', 'frame', 'link', 'img', 'object', 'embed', 'video', 'audio', 'source', 'base', 'form', 'svg']

// [pattern in script code, reason]
const SCRIPT_RULES = [
  [/\bfetch\s*\(/, 'fetch() loads from the network; inline the data in the script instead'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest loads from the network; inline the data in the script instead'],
  [/\b(WebSocket|EventSource|RTCPeerConnection)\b/, 'WebSocket, EventSource and WebRTC connections are not allowed'],
  [/\bnavigator\.sendBeacon\b/, 'navigator.sendBeacon sends data out and is not allowed'],
  [/\bimport\s*\(/, 'Dynamic import() loads code from elsewhere; paste that code into the script'],
  [/\bimportScripts\b|\bnew\s+(Shared)?Worker\b|\bserviceWorker\b/, 'Workers are not available while rendering'],
  [/\.src\s*=|\bsetAttribute\s*\(\s*["'](src|href)["']/, 'Setting .src (images, media, scripts) loads from the network; draw it on the canvas instead'],
  [/\beval\s*\(|\bnew\s+Function\b/, 'eval and new Function are blocked by the renderer'],
  [/\bdocument\.write\b/, 'document.write is not supported; draw on the canvas instead'],
  [/\bcreateElement\s*\(\s*["']canvas["']/, 'createElement("canvas") makes a second canvas; draw on the one in the HTML'],
  [/\b(localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/, 'Browser storage is not available while rendering'],
  [/\bwindow\.onload\b|\baddEventListener\s*\(\s*["'](load|DOMContentLoaded)["']/, 'Code waiting for the load event may never run: move the setup to the top level of the script']
]

const attribute = (tag, name) => {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return match ? (match[1] ?? match[2] ?? match[3]) : null
}

const sizeOf = (value, fallback) => {
  const n = /^\d+$/.test(String(value || '').trim()) ? Number(value) : null
  return n === null ? fallback : Math.min(SIZE_LIMITS.max, Math.max(SIZE_LIMITS.min, n))
}

const prelude = (canvasId) => [
  '// Imported from an HTML sketch: the page\'s own animation loop is off (frames come from render) and the canvas keeps the render size',
  'window.requestAnimationFrame = function () { return 0 }',
  ';(function () {',
  '  var stage = document.getElementById(\'stage\')',
  '  ;[\'width\', \'height\'].forEach(function (key) { var size = stage[key]; Object.defineProperty(stage, key, { get: function () { return size }, set: function () {}, configurable: true }) })',
  ...(canvasId
    ? [
        `  var id = ${JSON.stringify(canvasId)}`,
        '  var byId = document.getElementById.bind(document)',
        '  var query = document.querySelector.bind(document)',
        '  document.getElementById = function (name) { return name === id ? stage : byId(name) }',
        '  document.querySelector = function (selector) { return selector === \'#\' + id ? stage : query(selector) }'
      ]
    : []),
  '})()'
]

// html -> { code, width, height, pattern: 'render' | 'draw', notes, preludeLines }
const importHtml = (html) => {
  if (typeof html !== 'string' || !html.trim()) throw bad('html must be a non-empty string')
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) throw bad(`html must be at most ${MAX_HTML_BYTES / 1024} KB`)
  const reasons = []
  const notes = []
  const source = html.replace(/<!--[\s\S]*?-->/g, '')

  const scripts = [...source.matchAll(SCRIPT_TAG)].map(([, attrs, body]) => ({ attrs, body }))
  const markup = source.replace(SCRIPT_TAG, '')

  for (const tag of BLOCKED_TAGS) {
    if (new RegExp(`<${tag}\\b`, 'i').test(markup)) reasons.push(`<${tag}> elements are not allowed: the sketch may only use its canvas`)
  }
  const linked = /<[a-z][^>]*\s(src|href)\s*=/i.exec(markup)
  if (linked) reasons.push(`A ${linked[1]}= attribute points outside the page; everything must be inline`)
  if (/url\s*\(/i.test(markup) || /@import\b/i.test(markup)) reasons.push('CSS url() and @import load from the network; remove them')
  if (/\son[a-z]+\s*=/i.test(markup)) reasons.push('Inline event handlers such as onload= are not run; move the setup to the top level of the script')
  const styles = (markup.match(/<style\b/gi) || []).length
  if (styles) notes.push(`Dropped ${styles} <style> block(s): only the canvas drawing is rendered`)

  const canvases = markup.match(/<canvas\b[^>]*>/gi) || []
  if (canvases.length !== 1) reasons.push(`The HTML must have exactly one <canvas> (found ${canvases.length})`)
  const canvasTag = canvases[0] || ''
  const width = sizeOf(attribute(canvasTag, 'width'), DEFAULT_SIZE.width)
  const height = sizeOf(attribute(canvasTag, 'height'), DEFAULT_SIZE.height)
  if (canvasTag && (attribute(canvasTag, 'width') === null || attribute(canvasTag, 'height') === null)) {
    notes.push(`The canvas has no width and height attributes: rendering at ${DEFAULT_SIZE.width}x${DEFAULT_SIZE.height}`)
  }
  const rawId = attribute(canvasTag, 'id')
  const canvasId = rawId && /^[A-Za-z][A-Za-z0-9_:.-]{0,63}$/.test(rawId) ? rawId : null

  for (const { attrs } of scripts) {
    if (attribute(attrs, 'src') !== null) reasons.push('<script src> loads code from elsewhere; paste the code into an inline script')
    const type = (attribute(attrs, 'type') || '').trim().toLowerCase()
    if (type === 'module') reasons.push('Module scripts (type="module") are not supported; use a classic inline script without import')
    else if (!CLASSIC_TYPES.includes(type)) reasons.push(`Scripts of type "${type}" are not supported`)
  }
  const code = scripts.filter(s => attribute(s.attrs, 'src') === null).map(s => s.body.replace(/^\n+|\s+$/g, '')).filter(Boolean).join('\n\n')
  if (!code) reasons.push('The HTML has no inline <script> with the drawing code')
  for (const [rule, reason] of SCRIPT_RULES) if (rule.test(code)) reasons.push(reason)

  const hasRender = /\bfunction\s+render\s*\(|\b(?:const|let|var)\s+render\s*=/.test(code)
  const drawFunction = /\bfunction\s+draw\s*\(([^)]*)\)/.exec(code) || /\b(?:const|let|var)\s+draw\s*=\s*(?:function\s*\(([^)]*)\)|\(([^)]*)\)\s*=>|([A-Za-z_$][\w$]*)\s*=>)/.exec(code)
  const pattern = hasRender ? 'render' : drawFunction ? 'draw' : null
  if (code && !pattern) reasons.push('Define the drawing as function render(ctx, info) or draw(t) (t in seconds); the renderer calls it once per frame')
  if (pattern === 'draw') {
    const params = (drawFunction[1] ?? drawFunction[2] ?? drawFunction[3] ?? drawFunction[4] ?? '').split(',').map(p => p.trim()).filter(Boolean)
    if (params.length > 1) reasons.push(`draw(t) takes one argument, the time in seconds (found draw(${params.join(', ')})); use render(ctx, info) for more`)
  }

  if (reasons.length) throw unprocessable(`This HTML cannot be imported: ${reasons[0]}`, { reasons })
  const lines = prelude(canvasId)
  const trailer = pattern === 'draw' ? ['', 'function render (ctx, info) { draw(info.t) }'] : []
  return { code: [...lines, code, ...trailer].join('\n'), width, height, pattern, notes, preludeLines: lines.length }
}

module.exports = { importHtml, MAX_HTML_BYTES }
