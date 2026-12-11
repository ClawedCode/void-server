// Prompt template renderer: a small, fixed template language for prompts (see docs/PROMPTS.md).
//
//   {{name}}  {{a.b}}  {{.}}        insert a value
//   {{#name}} ... {{/name}}         section: once for a truthy value, once per item for an array
//   {{^name}} ... {{/name}}         inverted section: when the value is falsy or an empty array
//   {{! comment }}                  nothing
//
// Values are inserted as they are: no HTML escaping, no `$` replacement patterns, and a value's own
// text is never read as a template, so a memory or message containing "{{x}}" stays literal.
// A section, inverted, closing or comment tag alone on its line takes the whole line with it
// (trimStandalone, on by default). Unknown names render as nothing; renderWithReport lists them and
// strict mode throws them. Partials, delimiter changes, triple braces and {{& }} are lint errors.

const NAME_RE = /^(?:\.|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/
const BLANK_BEFORE = /^[ \t]*$/
const BLANK_AFTER = /^[ \t]*\r?$/
// Tags that may stand alone on a line; a variable alone on its line is content and stays.
const STANDALONE_KINDS = new Set(['section', 'inverted', 'close', 'comment'])
const SIGILS = { '#': 'section', '^': 'inverted', '/': 'close' }
const OPENERS = { section: '#', inverted: '^' }

class TemplateError extends Error {
  constructor (message, code, details = {}) {
    super(message)
    this.name = 'TemplateError'
    this.code = code
    Object.assign(this, details)
  }
}

// 1-based line and column (in characters) of an offset.
const positionOf = (template, offset) => {
  const lineStart = template.lastIndexOf('\n', offset - 1) + 1
  let line = 1
  for (let i = template.indexOf('\n'); i !== -1 && i < offset; i = template.indexOf('\n', i + 1)) line++
  return { line, column: [...template.slice(lineStart, offset)].length + 1 }
}

const UNSUPPORTED = {
  '>': 'Partials {{> name}} are not supported',
  '=': 'Delimiter changes {{= =}} are not supported',
  '&': '{{& }} is not needed: values are never escaped; use {{name}}'
}

// Tags with their offsets, and syntax errors (each with its offset).
const scan = (template) => {
  const tags = []
  const errors = []
  let pos = 0
  for (let start = template.indexOf('{{', pos); start !== -1; start = template.indexOf('{{', pos)) {
    const close = template.indexOf('}}', start + 2)
    if (close === -1) {
      errors.push({ offset: start, message: 'Tag is not closed: missing }}' })
      break
    }
    const triple = template[start + 2] === '{'
    const end = triple && template[close + 2] === '}' ? close + 3 : close + 2
    const raw = template.slice(start, end)
    const content = template.slice(start + 2, close).trim()
    pos = end
    if (triple) {
      errors.push({ offset: start, message: 'Triple braces {{{ }}} are not needed: values are never escaped; use {{name}}' })
      continue
    }
    if (content[0] === '!') {
      tags.push({ kind: 'comment', start, end })
      continue
    }
    if (!content) {
      errors.push({ offset: start, message: `Empty tag ${raw}` })
      continue
    }
    if (UNSUPPORTED[content[0]]) {
      errors.push({ offset: start, message: UNSUPPORTED[content[0]] })
      continue
    }
    const kind = SIGILS[content[0]] || 'variable'
    const name = kind === 'variable' ? content : content.slice(1).trim()
    if (!NAME_RE.test(name)) {
      errors.push({ offset: start, message: `Invalid name "${name}" in ${raw}` })
      continue
    }
    tags.push({ kind, name, start, end })
  }
  return { tags, errors }
}

// The range a tag removes from the output: the tag itself, or its whole line when it stands alone.
const cutRange = (template, tag, trimStandalone) => {
  if (!trimStandalone || !STANDALONE_KINDS.has(tag.kind)) return [tag.start, tag.end]
  const lineStart = template.lastIndexOf('\n', tag.start - 1) + 1
  const newline = template.indexOf('\n', tag.end)
  const lineEnd = newline === -1 ? template.length : newline
  if (!BLANK_BEFORE.test(template.slice(lineStart, tag.start)) || !BLANK_AFTER.test(template.slice(tag.end, lineEnd))) {
    return [tag.start, tag.end]
  }
  return [lineStart, newline === -1 ? template.length : newline + 1]
}

/**
 * Parse into a node tree: { type: 'text', text } | { type: 'variable', name, start }
 * | { type: 'section' | 'inverted', name, start, children }. Errors are { line, column, message },
 * in template order.
 */
const parse = (template, { trimStandalone = true } = {}) => {
  const source = String(template ?? '')
  const { tags, errors } = scan(source)
  const root = { children: [] }
  const stack = [root]
  const top = () => stack[stack.length - 1]
  let cursor = 0

  for (const tag of tags) {
    const [cutStart, cutEnd] = cutRange(source, tag, trimStandalone)
    if (cutStart > cursor) top().children.push({ type: 'text', text: source.slice(cursor, cutStart) })
    cursor = cutEnd

    if (tag.kind === 'variable') top().children.push({ type: 'variable', name: tag.name, start: tag.start })
    else if (tag.kind === 'section' || tag.kind === 'inverted') {
      const node = { type: tag.kind, name: tag.name, start: tag.start, children: [] }
      top().children.push(node)
      stack.push(node)
    } else if (tag.kind === 'close') {
      const open = top()
      if (open === root) {
        errors.push({ offset: tag.start, message: `Closing tag {{/${tag.name}}} has no open section` })
      } else if (open.name === tag.name) {
        stack.pop()
      } else {
        const at = positionOf(source, open.start)
        errors.push({
          offset: tag.start,
          message: `Closing tag {{/${tag.name}}} does not match {{${OPENERS[open.type]}${open.name}}} opened at line ${at.line}, column ${at.column}`
        })
        // Close up to a matching open section if there is one; otherwise ignore the stray tag.
        const match = stack.findLastIndex((node, i) => i > 0 && node.name === tag.name)
        if (match > 0) stack.length = match
      }
    }
  }
  if (cursor < source.length) top().children.push({ type: 'text', text: source.slice(cursor) })
  for (const open of stack.slice(1)) {
    errors.push({ offset: open.start, message: `Section {{${OPENERS[open.type]}${open.name}}} is never closed` })
  }

  const located = errors
    .sort((a, b) => a.offset - b.offset)
    .map(({ offset, message }) => ({ ...positionOf(source, offset), message }))
  return { nodes: root.children, errors: located, source }
}

/** Syntax errors: [{ line, column, message }], empty when the template is valid. */
const lint = (template) => parse(template).errors

const isObject = (value) => value !== null && typeof value === 'object'
const hasOwn = (value, key) => isObject(value) && Object.prototype.hasOwnProperty.call(value, key)

// Own properties only, so nothing reaches prototypes ({{constructor}}, {{__proto__}}).
const lookup = (name, stack) => {
  if (name === '.') return stack[stack.length - 1]
  const [first, ...rest] = name.split('.')
  for (let i = stack.length - 1; i >= 0; i--) {
    if (!hasOwn(stack[i], first)) continue
    let value = stack[i][first]
    for (const key of rest) {
      if (!hasOwn(value, key)) return undefined
      value = value[key]
    }
    return value
  }
  return undefined
}

const toText = (value) => {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (Array.isArray(value)) return value.map(toText).join('\n')
  if (isObject(value)) return JSON.stringify(value, null, 2)
  return ''
}

const isEmpty = (value) => !value || (Array.isArray(value) && value.length === 0)

const renderNodes = (nodes, stack, out, onMissing) => {
  for (const node of nodes) {
    if (node.type === 'text') {
      out.push(node.text)
      continue
    }
    const value = lookup(node.name, stack)
    if (value === undefined) onMissing(node)
    if (node.type === 'variable') out.push(toText(value))
    else if (node.type === 'inverted') {
      if (isEmpty(value)) renderNodes(node.children, stack, out, onMissing)
    } else if (!isEmpty(value)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        stack.push(item)
        renderNodes(node.children, stack, out, onMissing)
        stack.pop()
      }
    }
  }
}

/**
 * Render and report: { output, missing: [{ name, line, column }] } (each unknown tag once).
 * Throws TemplateError TEMPLATE_SYNTAX (with .errors) when the template does not lint clean.
 */
const renderWithReport = (template, view = {}, { trimStandalone = true } = {}) => {
  const { nodes, errors, source } = parse(template, { trimStandalone })
  if (errors.length) {
    const first = errors[0]
    throw new TemplateError(`Template syntax error at line ${first.line}, column ${first.column}: ${first.message}`, 'TEMPLATE_SYNTAX', { errors })
  }
  const missing = new Map()
  const out = []
  renderNodes(nodes, [view], out, (node) => {
    if (!missing.has(node.start)) missing.set(node.start, { name: node.name, ...positionOf(source, node.start) })
  })
  return { output: out.join(''), missing: [...missing.values()] }
}

/** Render to a string. options: trimStandalone (default true), strict (throw TEMPLATE_MISSING for unknown names). */
const render = (template, view = {}, { strict = false, trimStandalone = true } = {}) => {
  const { output, missing } = renderWithReport(template, view, { trimStandalone })
  if (strict && missing.length) {
    const names = [...new Set(missing.map(m => m.name))].join(', ')
    throw new TemplateError(`Unknown name(s) in template: ${names}`, 'TEMPLATE_MISSING', { missing })
  }
  return output
}

/** Names a template looks up (variables and sections, not {{.}}), with their section depth and position. */
const tagNames = (template) => {
  const { nodes, source } = parse(template)
  const names = []
  const walk = (list, depth) => {
    for (const node of list) {
      if (node.type === 'text') continue
      if (node.name !== '.') names.push({ name: node.name, depth, ...positionOf(source, node.start) })
      if (node.children) walk(node.children, depth + 1)
    }
  }
  walk(nodes, 0)
  return names
}

module.exports = { render, renderWithReport, lint, parse, tagNames, TemplateError, NAME_RE }
