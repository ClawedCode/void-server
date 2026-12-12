// Inline tool calls ({{@plugin.tool key=value}}) in owner text: the strict parser, the expander's limits,
// and the registry side (only tools registered as pure text tools can be called inline).
const test = require('node:test')
const assert = require('node:assert/strict')
const { parsePlaceholder, expandInlineTools, LIMITS } = require('../../server/lib/inline-tools')
const { createToolRegistry } = require('../../server/services/mcp/tool-registry')

const parse = (text) => parsePlaceholder(text, 0)

test('parses a placeholder with bare words, quoted strings, numbers, booleans and arrays', () => {
  const { call, end, error } = parse('{{@ascii.box style=double text="hello \\"you\\"\\nthere" padding=2 wide=true values=[1, -2.5, 3e2] labels=["a", b]}} tail')
  assert.equal(error, undefined)
  assert.equal(call.plugin, 'ascii')
  assert.equal(call.tool, 'box')
  assert.deepEqual(call.args, { style: 'double', text: 'hello "you"\nthere', padding: 2, wide: true, values: [1, -2.5, 300], labels: ['a', 'b'] })
  assert.equal(end, '{{@ascii.box style=double text="hello \\"you\\"\\nthere" padding=2 wide=true values=[1, -2.5, 3e2] labels=["a", b]}}'.length)
})

test('a placeholder with no arguments, and "}}" inside a quoted string', () => {
  assert.deepEqual(parse('{{@ascii.banner}}').call, { name: 'ascii.banner', plugin: 'ascii', tool: 'banner', args: {} })
  assert.deepEqual(parse('{{@ascii.box text="a }} b"}}').call.args, { text: 'a }} b' })
})

test('the parser refuses anything outside its grammar', () => {
  const cases = [
    ['{{@ascii}}', /name/],
    ['{{@.box}}', /name/],
    ['{{@ascii.box text=}}', /value/],
    ['{{@ascii.box text="open}}', /unterminated/],
    ['{{@ascii.box text="bad \\q escape"}}', /escape/],
    ['{{@ascii.box text=hello text=again}}', /twice/],
    ['{{@ascii.box __proto__=1}}', /not allowed/],
    ['{{@ascii.box values=[[1]]}}', /nested/],
    ['{{@ascii.box values=[1, 2}}', /array/],
    ['{{@ascii.box n=12abc}}', /value/],
    ['{{@ascii.box text=`whoami`}}', /value/],
    ['{{@ascii.box text=$(id)}}', /value/],
    ['{{@ascii.box style=double', /}}/],
    ['{{@ascii.boxstyle=double}}', /name|argument/],
    ['{{@ascii.box style = double}}', /=/]
  ]
  for (const [text, pattern] of cases) {
    const { error } = parse(text)
    assert.ok(error, `expected an error for ${text}`)
    assert.match(error, pattern, text)
  }
})

test('the parser caps the argument count and array length', () => {
  const many = Array.from({ length: LIMITS.MAX_ARGS + 1 }, (_, i) => `a${i}=1`).join(' ')
  assert.match(parse(`{{@ascii.box ${many}}}`).error, /arguments/)
  const long = Array.from({ length: LIMITS.MAX_ARRAY + 1 }, () => '1').join(',')
  assert.match(parse(`{{@ascii.chart values=[${long}]}}`).error, /array/)
})

// A lookup over a few fake tools: echo (returns its args as text), fail, json, big and slow
const fakeTools = {
  'demo.echo': { handler: (args) => `<${Object.entries(args).map(([k, v]) => `${k}:${JSON.stringify(v)}`).join(',')}>` },
  'demo.fail': { handler: () => { throw new Error('bad style "x"') } },
  'demo.json': { handler: () => ({ not: 'text' }) },
  'demo.big': { handler: () => 'x'.repeat(LIMITS.MAX_OUTPUT + 1) },
  'demo.half': { handler: () => 'y'.repeat(LIMITS.MAX_OUTPUT) },
  'demo.nested': { handler: () => '{{@demo.echo a=1}}' },
  'demo.slow': { handler: () => new Promise(resolve => setTimeout(() => resolve('late'), LIMITS.TIMEOUT_MS + 500)) }
}
const lookup = (name) => fakeTools[name] || null

test('expands placeholders in place and keeps the rest of the text', async () => {
  const result = await expandInlineTools('A {{@demo.echo n=1}} B {{@demo.echo s="x"}} C', { lookup })
  assert.equal(result.text, 'A <n:1> B <s:"x"> C')
  assert.equal(result.calls, 2)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.segments.map(s => s.type), ['text', 'tool', 'text', 'tool', 'text'])
})

test('text without placeholders comes back as one text segment', async () => {
  const result = await expandInlineTools('plain {{ not a call }} text', { lookup })
  assert.deepEqual(result, { text: 'plain {{ not a call }} text', segments: [{ type: 'text', value: 'plain {{ not a call }} text' }], calls: 0, errors: [] })
})

test('unknown tools, parse errors and failing tools leave a visible inline error', async () => {
  const result = await expandInlineTools('a {{@demo.nope x=1}} b {{@demo.echo x=}} c {{@demo.fail}} d {{@demo.json}}', { lookup })
  assert.equal(result.calls, 2)
  assert.deepEqual(result.segments.filter(s => s.type === 'error').map(s => s.value), [
    '[@demo.nope: unknown inline tool]',
    '[@demo.echo: expected a value after "x="]',
    '[@demo.fail: bad style "x"]',
    '[@demo.json: the tool did not return text]'
  ])
  assert.equal(result.errors.length, 4)
  assert.match(result.text, /^a \[@demo\.nope: unknown inline tool\] b /)
})

test('tool output is inserted literally, never expanded again', async () => {
  const result = await expandInlineTools('{{@demo.nested}}', { lookup })
  assert.equal(result.text, '{{@demo.echo a=1}}')
  assert.equal(result.calls, 1)
})

test('the call count is bounded; calls past the budget are not run', async () => {
  let runs = 0
  const counting = () => ({ handler: () => { runs++; return 'ok' } })
  const text = Array.from({ length: LIMITS.MAX_CALLS + 4 }, () => '{{@demo.count}}').join(' ')
  const result = await expandInlineTools(text, { lookup: counting, maxCalls: 100 })
  assert.equal(runs, LIMITS.MAX_CALLS)
  assert.equal(result.calls, LIMITS.MAX_CALLS)
  assert.equal(result.errors.length, 4)
  assert.match(result.errors[0].message, /more than 16 inline tool calls/)

  runs = 0
  const two = await expandInlineTools('{{@demo.count}}{{@demo.count}}{{@demo.count}}', { lookup: counting, maxCalls: 2 })
  assert.equal(runs, 2)
  assert.equal(two.errors.length, 1)
  assert.equal((await expandInlineTools('{{@demo.count}}', { lookup: counting, maxCalls: 0 })).calls, 0)
})

test('output size is bounded per call and in total', async () => {
  const big = await expandInlineTools('{{@demo.big}}', { lookup })
  assert.deepEqual(big.errors.map(e => e.message), ['the output is too large'])
  const total = Math.floor(LIMITS.MAX_TOTAL_OUTPUT / LIMITS.MAX_OUTPUT)
  const many = await expandInlineTools('{{@demo.half}}'.repeat(total + 1), { lookup, maxCalls: LIMITS.MAX_CALLS })
  assert.equal(many.segments.filter(s => s.type === 'tool').length, total)
  assert.match(many.errors[0].message, /total/)
})

test('a tool that never answers times out', async () => {
  const result = await expandInlineTools('{{@demo.slow}}', { lookup })
  assert.deepEqual(result.errors.map(e => e.message), ['the tool took too long'])
})

test('text over the size cap is returned unexpanded with an error', async () => {
  const text = `${'a'.repeat(LIMITS.MAX_TEXT)}{{@demo.echo}}`
  const result = await expandInlineTools(text, { lookup })
  assert.equal(result.text, text)
  assert.equal(result.calls, 0)
  assert.match(result.errors[0].message, /too long/)
})

test('a missing closing "}}" turns the rest of the text into the error marker', async () => {
  const result = await expandInlineTools('before {{@demo.echo text="x"', { lookup })
  assert.equal(result.text, 'before [@demo.echo: missing closing "}}"]')
})

test('registry: only tools registered as pure can be called inline, by "<short>.<tool>"', async () => {
  const registry = createToolRegistry()
  const text = registry.forPlugin('void-plugin-text')
  text.register({ name: 'upper', description: 'Upper-case text', pure: true, handler: ({ s }) => String(s).toUpperCase() })
  text.register({ name: 'stats', description: 'Not pure', handler: () => 'side effects' })
  assert.throws(() => text.register({ name: 'both', description: 'd', pure: true, write: true, handler: () => '' }), /pure/)
  // An underscore in the tool name keeps the mapping unambiguous: "<short>.<tool>" must match the plugin
  registry.forPlugin('void-plugin-text_x').register({ name: 'y', description: 'Another plugin', pure: true, handler: () => 'other' })

  assert.equal(registry.list().find(t => t.name === 'text_upper').pure, true)
  assert.deepEqual(registry.inlineTools(), [
    { name: 'text.upper', description: 'Upper-case text' },
    { name: 'text_x.y', description: 'Another plugin' }
  ])
  const result = await text.expandInline('{{@text.upper s="hi"}} {{@text.stats}} {{@text.x_y}} {{@text_x.y}}')
  assert.equal(result.text, 'HI [@text.stats: unknown inline tool] [@text.x_y: unknown inline tool] other')
  assert.deepEqual(text.inlineTools(), registry.inlineTools())
})
