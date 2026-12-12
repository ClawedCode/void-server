// Guard: every <label> in the client and plugin pages names a control. It either points at one with
// htmlFor (a literal htmlFor needs a matching literal id in the same file) or wraps the control.
// A caption over a group of controls or a read-only value is a <span>/<p>, a fieldset legend, or a
// span the group names with aria-labelledby.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
const SOURCE_DIRS = ['client/src', ...fs.readdirSync(path.join(ROOT, 'plugins'))
  .filter(name => name.startsWith('void-plugin-'))
  .map(name => `plugins/${name}/client`)]

// Wrapped controls: native ones, components that render a native input, and a wrapper's children
const WRAPPED_CONTROL = /<(input|select|textarea|NumberInput)\b|\{children\}/

const jsxFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' ? [] : jsxFiles(full)
  return /\.jsx$/.test(entry.name) ? [full] : []
})

// Index of the '>' that ends the JSX opening tag starting at `start`, skipping '>' inside {expressions}
const openingTagEnd = (source, start) => {
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') depth--
    else if (source[i] === '>' && depth === 0) return i
  }
  return -1
}

const labelProblems = (source) => {
  const problems = []
  for (const match of source.matchAll(/<label\b/g)) {
    const line = source.slice(0, match.index).split('\n').length
    const end = openingTagEnd(source, match.index)
    const openTag = source.slice(match.index, end + 1)
    const htmlFor = openTag.match(/\bhtmlFor=(?:"([^"]*)"|\{)/)
    if (htmlFor) {
      if (htmlFor[1] !== undefined && !source.includes(`id="${htmlFor[1]}"`)) problems.push(`${line}: no element has id="${htmlFor[1]}"`)
      continue
    }
    const body = openTag.endsWith('/>') ? '' : source.slice(end + 1, source.indexOf('</label>', end))
    if (!WRAPPED_CONTROL.test(body)) problems.push(`${line}: label has no htmlFor and wraps no control`)
  }
  return problems
}

test('the label check catches unassociated labels and accepts associated ones', () => {
  assert.deepEqual(labelProblems('<label className="a">Name</label><input />'), ['1: label has no htmlFor and wraps no control'])
  assert.deepEqual(labelProblems('<label htmlFor="n">Name</label><input id="m" />'), ['1: no element has id="n"'])
  assert.deepEqual(labelProblems('<label htmlFor="n">Name</label><input id="n" />'), [])
  assert.deepEqual(labelProblems('<label htmlFor={id}>Name</label>'), [])
  assert.deepEqual(labelProblems('<label className={x > 1 ? "a" : "b"}>\n  <input type="checkbox" /> On\n</label>'), [])
})

test('every label names a control', () => {
  const offenders = SOURCE_DIRS.map(dir => path.join(ROOT, dir)).filter(fs.existsSync).flatMap(jsxFiles)
    .flatMap(file => labelProblems(fs.readFileSync(file, 'utf8'))
      .map(problem => `${path.relative(ROOT, file).split(path.sep).join('/')}:${problem}`))
  assert.deepEqual(offenders, [], 'add htmlFor/id, wrap the control, or make a caption a <span>/<p> (see tests/unit/guards/label-association.test.js)')
})
