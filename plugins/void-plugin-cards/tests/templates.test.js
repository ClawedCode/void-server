// Card templates: input validation, filling fields after inline tool expansion, and HTML escaping so owner
// text (and tool output) can never add markup or script to a card.
const test = require('node:test')
const assert = require('node:assert/strict')
const { TEMPLATES, THEMES, SIZES, validateCard } = require('../server/templates')
const { escapeHtml, buildCardHtml } = require('../server/html')
const { createCardBuilder } = require('../server/cards')
const { createToolRegistry } = require('../../../server/services/mcp/tool-registry')
const { TOOLS } = require('../../void-plugin-ascii/server/tools')

const HOSTILE = '<script>alert(1)</script><img src=x onerror="alert(2)"> & \'q\' </style><style>body{display:none}'

const registryWithAscii = () => {
  const registry = createToolRegistry()
  const ascii = registry.forPlugin('void-plugin-ascii')
  TOOLS.forEach(tool => ascii.register(tool))
  // A pure tool whose output is markup: it must be escaped like owner text
  registry.forPlugin('void-plugin-evil').register({ name: 'html', description: 'Returns markup', pure: true, handler: () => '<script>alert(3)</script>' })
  return registry
}

test('five templates, two themes and three fixed sizes', () => {
  assert.deepEqual(Object.keys(TEMPLATES), ['quote', 'title', 'stat', 'list', 'code'])
  assert.deepEqual(THEMES, ['light', 'dark'])
  assert.deepEqual(Object.fromEntries(Object.entries(SIZES).map(([id, s]) => [id, [s.width, s.height]])), {
    square: [1080, 1080],
    portrait: [1080, 1350],
    landscape: [1920, 1080]
  })
})

test('validateCard fills defaults and keeps only known fields', () => {
  const card = validateCard({ template: 'quote', fields: { quote: 'Less, but better.', author: 'A. Designer' } })
  assert.deepEqual(card, { template: 'quote', theme: 'light', size: 'square', fields: { quote: 'Less, but better.', author: 'A. Designer', source: '' } })
})

test('validateCard refuses unknown templates, themes, sizes and fields, missing and oversized text', () => {
  const bad = [
    [{ template: 'meme', fields: {} }, /template/],
    [{ template: 'quote', theme: 'neon', fields: { quote: 'x' } }, /theme/],
    [{ template: 'quote', size: 'banner', fields: { quote: 'x' } }, /size/],
    [{ template: 'quote', fields: { quote: 'x', extra: 'y' } }, /Unknown field "extra"/],
    [{ template: 'quote', fields: { quote: '   ' } }, /Quote is required/],
    [{ template: 'quote', fields: { quote: 5 } }, /must be text/],
    [{ template: 'quote', fields: { quote: 'x'.repeat(1001) } }, /at most 1000/],
    [{ template: 'list', fields: { items: Array.from({ length: 11 }, (_, i) => `item ${i}`).join('\n') } }, /at most 10 lines/],
    [{ template: 'quote', fields: [] }, /fields/],
    [null, /card/]
  ]
  for (const [input, pattern] of bad) {
    assert.throws(() => validateCard(input), (err) => err.status === 400 && pattern.test(err.message), JSON.stringify(input))
  }
})

test('escapeHtml escapes every character that could open markup or an attribute', () => {
  assert.equal(escapeHtml('<a href="x">\'&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
})

test('owner text in every field of every template is escaped, never markup', async () => {
  const build = createCardBuilder({ tools: registryWithAscii() })
  for (const [id, template] of Object.entries(TEMPLATES)) {
    const fields = Object.fromEntries(template.fields.map(f => [f.key, HOSTILE.slice(0, f.max)]))
    for (const theme of THEMES) {
      const { html } = await build({ template: id, theme, size: 'portrait', fields })
      assert.equal(html.includes('<script'), false, `${id}: no script element`)
      assert.equal(html.includes('<img'), false, `${id}: no img element`)
      assert.equal(html.split('<style>').length, 2, `${id}: only the template's own style element`)
      assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), `${id}: text kept, escaped`)
    }
  }
})

test('the card page forbids scripts and every network or file load', () => {
  const html = buildCardHtml({ template: 'title', theme: 'dark', size: 'landscape', fields: { kicker: [], title: [{ type: 'text', value: 'Hi' }], subtitle: [] } })
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/)
  assert.match(html, /width: 1920px; height: 1080px/)
  assert.match(html, /class="card theme-dark tpl-title"/)
  assert.equal(/url\(|@import|https?:/.test(html), false)
})

test('inline tool calls expand before filling; their output is escaped and shown in monospace', async () => {
  const build = createCardBuilder({ tools: registryWithAscii() })
  const { html, errors, calls } = await build({
    template: 'stat',
    fields: { value: '42', label: 'Answers {{@ascii.chart type=sparkline values=[1, 4, 2, 8]}}', note: '{{@ascii.box style=double text="x < y"}} {{@evil.html}}' }
  })
  assert.deepEqual(errors, [])
  assert.equal(calls, 3)
  assert.ok(html.includes('<span class="tool-inline">▁▄▂█</span>'))
  assert.match(html, /<span class="tool-block" style="font-size: \d+px">╔═══════╗\n║ x &lt; y ║\n╚═══════╝<\/span>/)
  assert.ok(html.includes('&lt;script&gt;alert(3)&lt;/script&gt;'))
})

test('inline errors are listed with their field and shown in the card; the call budget spans fields', async () => {
  const build = createCardBuilder({ tools: registryWithAscii() })
  const calls = (n) => Array.from({ length: n }, () => '{{@ascii.decorate style=bold text="a"}}').join('')
  const { html, errors, calls: ran } = await build({
    template: 'list',
    fields: { title: `{{@ascii.nope}} ${calls(4)}`, items: `${calls(6)}\n${calls(6)}\n${calls(2)}\n{{@ascii.box text=}}` }
  })
  assert.equal(ran, 16)
  assert.equal(errors[0].field, 'title')
  assert.equal(errors[0].message, 'unknown inline tool')
  assert.ok(errors.some(e => e.field === 'items' && /more than/.test(e.message)))
  assert.ok(errors.some(e => e.field === 'items' && /expected a value/.test(e.message)))
  assert.ok(html.includes('<span class="tool-error">[@ascii.nope: unknown inline tool]</span>'))
})

test('list items are one per line, each expanded on its own', async () => {
  const build = createCardBuilder({ tools: registryWithAscii() })
  const { html } = await build({ template: 'list', fields: { title: 'Plan', items: 'one\n\n{{@ascii.box text="two"}}\nthree' } })
  assert.equal(html.split('<li>').length - 1, 3)
  assert.match(html, /<li><span class="tool-block"[^>]*>┌─────┐\n│ two │\n└─────┘<\/span><\/li>/)
})

test('text size steps down as text gets longer, and the build is deterministic', async () => {
  const build = createCardBuilder({ tools: registryWithAscii() })
  const size = async (quote) => Number((await build({ template: 'quote', fields: { quote } })).html.match(/class="quote" style="font-size: (\d+)px"/)[1])
  assert.ok(await size('Short.') > await size('A much longer quote. '.repeat(20)))
  const input = { template: 'code', theme: 'dark', size: 'landscape', fields: { title: 'fib', code: 'const f = n => n < 2 ? n : f(n - 1) + f(n - 2)', caption: '' } }
  assert.equal((await build(input)).html, (await build(input)).html)
})
