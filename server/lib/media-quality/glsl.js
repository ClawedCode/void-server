// Cheap text-level checks for fragment shaders. Heuristics, not a compiler: they catch the usual
// reasons a generated shader renders nothing, stalls the GPU or fails on WebGL1.
//   errors:   missing entry point (main / mainImage), unbalanced braces or parentheses
//   warnings: nested loops costing more than MAX_ITERATIONS per pixel (following calls into helpers),
//             helpers unreachable from the entry point, no time uniform (a static image), loop bounds
//             that are not constants and while loops (both outside GLSL ES 1.00, i.e. WebGL1)
const MAX_ITERATIONS = 10_000
const ENTRY_POINTS = new Set(['main', 'mainImage'])
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'do', 'return', 'else'])
const TIME_NAME = /^(?:iTime|iGlobalTime|iFrame|u_?time|time)$/i

// Comments become spaces so indexes and line numbers stay put
const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '))

const lineOf = (text, index) => {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

// Index of the bracket closing the one at `open` (the text is known to be balanced)
const matching = (text, open) => {
  const [o, c] = text[open] === '{' ? ['{', '}'] : ['(', ')']
  for (let depth = 0, i = open; i < text.length; i++) {
    if (text[i] === o) depth++
    else if (text[i] === c && --depth === 0) return i
  }
  return text.length
}

// Scans braces or parentheses; reports the first stray closer, or the innermost opener left unclosed
const balanceIssue = (text, open, close, code, label) => {
  const stack = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) stack.push(i)
    else if (text[i] === close) {
      if (!stack.length) {
        return { code, severity: 'error', line: lineOf(text, i), message: `Unexpected \`${close}\` with no matching \`${open}\`: remove it or add the missing opening ${label}.` }
      }
      stack.pop()
    }
  }
  if (!stack.length) return null
  const at = stack[stack.length - 1]
  return { code, severity: 'error', line: lineOf(text, at), message: `\`${open}\` is never closed: add the missing closing ${label}.` }
}

// Numeric #define and const declarations, used to resolve loop bounds
const constants = (text) => {
  const values = new Map()
  const set = (name, value) => { if (Number.isFinite(Number(value))) values.set(name, Number(value)) }
  for (const m of text.matchAll(/^[ \t]*#define\s+([A-Za-z_]\w*)\s+([-+]?[\d.]+(?:e[-+]?\d+)?)\s*$/gim)) set(m[1], m[2])
  for (const m of text.matchAll(/\bconst\s+(?:(?:lowp|mediump|highp)\s+)?(?:int|float|uint)\s+([A-Za-z_]\w*)\s*=\s*([-+]?[\d.]+(?:e[-+]?\d+)?)u?\s*;/gi)) set(m[1], m[2])
  return values
}

const valueOf = (expr, known) => {
  const e = expr.trim().replace(/u$/i, '')
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(e)) return Number(e)
  return known.has(e) ? known.get(e) : null
}

// Iteration count of `for (init; cond; step)`, or null when it is not built from constants
const iterations = (header, known) => {
  const [init = '', cond = '', step = ''] = header.split(';')
  const start = init.match(/([A-Za-z_]\w*)\s*=\s*(.+)$/)
  const test = cond.match(/^\s*([A-Za-z_]\w*)\s*(<=|<|>=|>|!=)\s*(.+?)\s*$/)
  if (!start || !test || start[1] !== test[1]) return { count: null, bound: cond.trim() }
  const v = test[1]
  const increment = step.trim()
  let delta = null
  if (increment === `${v}++` || increment === `++${v}`) delta = 1
  else if (increment === `${v}--` || increment === `--${v}`) delta = -1
  else {
    const m = increment.match(new RegExp(`^${v}\\s*([+-])=\\s*(.+)$`)) || increment.match(new RegExp(`^${v}\\s*=\\s*${v}\\s*([+-])\\s*(.+)$`))
    const amount = m && valueOf(m[2], known)
    if (amount !== null && amount !== undefined) delta = m[1] === '-' ? -amount : amount
  }
  const from = valueOf(start[2], known)
  const to = valueOf(test[3], known)
  if (from === null || to === null || !delta) return { count: null, bound: test[3] }
  const span = (to - from) / delta
  const op = test[2]
  const count = op === '<=' || op === '>=' ? Math.floor(span) + 1 : Math.ceil(span)
  return { count: Math.max(0, count), bound: test[3] }
}

const findLoops = (text, known) => {
  const loops = []
  // End of a loop body starting after the header: a block, a nested loop or a single statement
  const bodyEnd = (from) => {
    const at = text.slice(from).search(/\S/) + from
    if (text[at] === '{') return matching(text, at)
    const nested = text.slice(at).match(/^for\s*\(/)
    if (nested) return bodyEnd(matching(text, at + nested[0].length - 1) + 1)
    const semi = text.indexOf(';', at)
    return semi === -1 ? text.length : semi
  }
  for (const m of text.matchAll(/\bfor\s*\(/g)) {
    const open = m.index + m[0].length - 1
    const close = matching(text, open)
    loops.push({
      index: m.index,
      line: lineOf(text, m.index),
      body: [close + 1, bodyEnd(close + 1)],
      ...iterations(text.slice(open + 1, close), known)
    })
  }
  return loops
}

const findFunctions = (text) => {
  const functions = []
  for (const m of text.matchAll(/\b([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*\([^()]*\)\s*\{/g)) {
    if (KEYWORDS.has(m[1]) || KEYWORDS.has(m[2])) continue
    const open = m.index + m[0].length - 1
    const end = matching(text, open)
    const calls = [...text.slice(open, end).matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map(c => ({ name: c[1], index: open + c.index }))
    functions.push({ name: m[2], line: lineOf(text, m.index), body: [open, end], calls })
  }
  return functions
}

const within = (index, [start, end]) => index >= start && index < end

// Worst nested iteration count per pixel inside `fn`, following calls (memoised; recursion counts once)
const costOf = (fn, byName, loops, memo, visiting = new Set()) => {
  if (memo.has(fn)) return memo.get(fn)
  visiting.add(fn)
  const own = loops.filter(l => within(l.index, fn.body))
  const enclosing = (index) => own.filter(l => within(index, l.body))
  const product = (list) => list.reduce((n, l) => n * (l.count ?? 1), 1)
  let worst = { cost: 1, line: fn.line }
  const consider = (cost, outer) => {
    if (cost > worst.cost) worst = { cost, line: outer.length ? outer[0].line : fn.line }
  }
  for (const loop of own) {
    const outer = enclosing(loop.body[0])
    consider(product(outer), outer)
  }
  for (const call of fn.calls) {
    for (const callee of byName.get(call.name) || []) {
      if (visiting.has(callee)) continue
      const outer = enclosing(call.index)
      consider(product(outer) * costOf(callee, byName, loops, memo, visiting).cost, outer)
    }
  }
  visiting.delete(fn)
  memo.set(fn, worst)
  return worst
}

const checkGlslSource = (source) => {
  if (typeof source !== 'string') throw new Error('GLSL source must be a string')
  const text = stripComments(source)
  const issues = []

  const hasEntry = /\bvoid\s+main\s*\(/.test(text) || /\bmainImage\s*\(/.test(text)
  if (!hasEntry) {
    issues.push({ code: 'missing_entry_point', severity: 'error', message: 'No `void main()` or `mainImage()` found: the shader has no entry point, so nothing will draw.' })
  }
  const balance = [
    balanceIssue(text, '{', '}', 'unbalanced_braces', 'brace'),
    balanceIssue(text, '(', ')', 'unbalanced_parens', 'parenthesis')
  ].filter(Boolean)
  issues.push(...balance)
  // Structure cannot be trusted past a bracket mismatch
  if (balance.length) return { ok: false, issues }

  const known = constants(text)
  const loops = findLoops(text, known)
  const functions = findFunctions(text)
  const byName = new Map()
  for (const fn of functions) byName.set(fn.name, [...(byName.get(fn.name) || []), fn])
  const entries = functions.filter(fn => ENTRY_POINTS.has(fn.name))

  const memo = new Map()
  for (const entry of entries) {
    const { cost, line } = costOf(entry, byName, loops, memo)
    if (cost > MAX_ITERATIONS) {
      issues.push({
        code: 'expensive_loops', severity: 'warning', line,
        message: `Nested loops run about ${cost.toLocaleString('en-US')} iterations per pixel (over ${MAX_ITERATIONS.toLocaleString('en-US')}). ` +
          'Lower the loop counts or step sizes; at this cost the shader will stutter or time out on most GPUs.'
      })
    }
  }

  if (entries.length) {
    const reachable = new Set()
    const visit = (fn) => {
      if (reachable.has(fn.name)) return
      reachable.add(fn.name)
      for (const call of fn.calls) (byName.get(call.name) || []).forEach(visit)
    }
    entries.forEach(visit)
    for (const fn of functions) {
      if (!reachable.has(fn.name)) {
        issues.push({ code: 'unreachable_function', severity: 'warning', line: fn.line, message: `\`${fn.name}\` is never called from the entry point: call it or remove it.` })
      }
    }
  }

  const identifiers = new Set(text.match(/\b[A-Za-z_]\w*\b/g) || [])
  if (![...identifiers].some(name => TIME_NAME.test(name))) {
    issues.push({ code: 'no_time_uniform', severity: 'warning', message: 'No time uniform (such as `iTime`) is used, so the shader renders a still image. Drive the motion from time.' })
  }

  for (const loop of loops) {
    if (loop.count === null) {
      issues.push({ code: 'dynamic_loop_bound', severity: 'warning', line: loop.line, message: `Loop bound \`${loop.bound}\` is not a constant. WebGL1 (GLSL ES 1.00) only accepts loops with constant bounds: use a constant maximum and \`break\` early.` })
    }
  }
  for (const m of text.matchAll(/\bwhile\s*\(/g)) {
    issues.push({ code: 'while_loop', severity: 'warning', line: lineOf(text, m.index), message: 'While loops are not supported by WebGL1 (GLSL ES 1.00): use a `for` loop with a constant bound and `break`.' })
  }

  return { ok: !issues.some(i => i.severity === 'error'), issues }
}

module.exports = { checkGlslSource }
