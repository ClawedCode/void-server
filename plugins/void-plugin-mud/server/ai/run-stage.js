// Runs a MUD AI stage: loads its prompt file, fills in {{variables}} and calls the
// provider through ctx.services.ai. Everything (persona, instructions, context) goes
// in the prompt body because CLI providers ignore system prompts.
const fsp = require('fs').promises
const path = require('path')
const { STAGES } = require('./stages')
const { HttpError } = require('../lib/json-store')

const PROMPTS_DIR = path.join(__dirname, '..', 'prompts')

// {{{name}}} (same as {{name}}; nothing is escaped) or {{name}} / {{#name}} / {{^name}} / {{/name}}
const TAG = /\{\{\{\s*([^{}]+?)\s*\}\}\}|\{\{\s*([#^/]?)\s*([^{}]+?)\s*\}\}/g

// Line span of a section tag that sits alone on its line (only whitespace around it), else null
const standaloneLine = (template, start, end, last) => {
  const lineStart = template.lastIndexOf('\n', start - 1) + 1
  const newline = template.indexOf('\n', end)
  const lineEnd = newline === -1 ? template.length : newline + 1
  const alone = lineStart >= last &&
    /^[ \t]*$/.test(template.slice(lineStart, start)) &&
    /^[ \t]*\r?\n?$/.test(template.slice(end, lineEnd))
  return alone ? { lineStart, lineEnd } : null
}

// Template text → tree of strings, { name } variables and { name, inverted, children } sections.
// As in Mustache, a section tag alone on its line removes that whole line from the output.
const parse = (template) => {
  const root = { name: null, children: [] }
  const stack = [root]
  let last = 0
  for (const match of template.matchAll(TAG)) {
    const node = stack[stack.length - 1]
    const [, raw, sigil, name] = match
    const end = match.index + match[0].length
    const line = sigil ? standaloneLine(template, match.index, end, last) : null
    node.children.push(template.slice(last, line ? line.lineStart : match.index))
    last = line ? line.lineEnd : end
    if (raw) {
      node.children.push({ name: raw })
    } else if (sigil === '/') {
      if (node === root || node.name !== name) throw new Error(`Mismatched section close: {{/${name}}}`)
      stack.pop()
    } else if (sigil) {
      const section = { name, inverted: sigil === '^', children: [] }
      node.children.push(section)
      stack.push(section)
    } else {
      node.children.push({ name })
    }
  }
  if (stack.length > 1) throw new Error(`Unclosed section: {{#${stack[stack.length - 1].name}}}`)
  root.children.push(template.slice(last))
  return root.children
}

const isObject = (value) => value !== null && typeof value === 'object'

// Dotted lookup; the first segment resolves in the innermost section context that has it
const lookup = (contexts, name) => {
  if (name === '.') return contexts[contexts.length - 1]
  const [head, ...rest] = name.split('.')
  const scope = contexts.findLast(ctx => isObject(ctx) && Object.hasOwn(ctx, head))
  if (!scope) return undefined
  return rest.reduce((value, key) => (isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined), scope[head])
}

const toText = (value) => {
  if (value === undefined || value === null) return ''
  if (Array.isArray(value)) return value.join(', ')
  if (isObject(value)) return JSON.stringify(value)
  return String(value)
}

const isEmpty = (value) => !value || (Array.isArray(value) && value.length === 0)

const renderNodes = (nodes, contexts) => nodes.map(node => {
  if (typeof node === 'string') return node
  const value = lookup(contexts, node.name)
  if (!node.children) return toText(value)
  if (node.inverted) return isEmpty(value) ? renderNodes(node.children, contexts) : ''
  if (isEmpty(value)) return ''
  const items = Array.isArray(value) ? value : [value]
  return items.map(item => renderNodes(node.children, [...contexts, item])).join('')
}).join('')

/**
 * Mustache-like rendering: {{name}}, {{a.b}}, {{#name}}…{{/name}} (shown when truthy; an object
 * becomes the section's context, an array repeats it), {{^name}}…{{/name}} (shown when falsy or
 * empty) and {{.}}. Missing values render as ''. Substituted values are never re-parsed.
 */
const renderTemplate = (template, vars = {}) => renderNodes(parse(template), [vars])

const stageConfig = (stage) => {
  if (!Object.hasOwn(STAGES, stage)) throw new Error(`Unknown MUD stage: ${stage}`)
  return STAGES[stage]
}

const readPrompt = (promptsDir, stage) => fsp.readFile(path.join(promptsDir, stageConfig(stage).file), 'utf8')

/**
 * @param {{ ai: { generate: Function }, promptsDir?: string }} deps
 * @returns {(stage: string, vars?: object) => Promise<string|object>} text, or the parsed object for JSON stages.
 *   Provider failures surface as the ai service's 503/502; empty text or non-object JSON → 502.
 */
const createRunStage = ({ ai, promptsDir = PROMPTS_DIR }) => async (stage, vars = {}) => {
  const { tier, json } = stageConfig(stage)
  const prompt = renderTemplate(await readPrompt(promptsDir, stage), vars).trim()
  const result = await ai.generate(prompt, { tier, json })
  if (json && !(isObject(result) && !Array.isArray(result))) throw new HttpError(502, `AI returned non-object JSON for ${stage}`)
  if (!json && !(typeof result === 'string' && result.trim())) throw new HttpError(502, `AI returned empty output for ${stage}`)
  return result
}

module.exports = { createRunStage, renderTemplate, readPrompt, PROMPTS_DIR }
