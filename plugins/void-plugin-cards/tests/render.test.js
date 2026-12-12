// Cards through the real sandboxed renderer (skipped when no Chrome/Chromium is installed): PNGs at the
// fixed sizes, light and dark variants that differ, and the card's CSP blocking a script even if one ever
// reached the page.
const test = require('node:test')
const assert = require('node:assert/strict')
const { findChrome } = require('../../../server/services/chrome-finder')
const render = require('../../../server/services/render-service')
const { createToolRegistry } = require('../../../server/services/mcp/tool-registry')
const { TOOLS } = require('../../void-plugin-ascii/server/tools')
const { createCardBuilder } = require('../server/cards')
const { SIZES } = require('../server/templates')

const skip = findChrome() ? false : 'Chrome/Chromium not found'
const pngSize = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)]

const builder = () => {
  const registry = createToolRegistry()
  const ascii = registry.forPlugin('void-plugin-ascii')
  TOOLS.forEach(tool => ascii.register(tool))
  return createCardBuilder({ tools: registry })
}

test.after(() => render.close())

test('each size renders a PNG of exactly that size', { skip }, async () => {
  const build = builder()
  for (const [size, { width, height }] of Object.entries(SIZES)) {
    const { html } = await build({ template: 'stat', size, fields: { value: '87%', label: 'Tests passing {{@ascii.chart type=sparkline values=[3, 5, 4, 8]}}' } })
    const png = await render.htmlToPng(html, { width, height })
    assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
    assert.deepEqual(pngSize(png), [width, height], size)
  }
})

test('light and dark variants differ; a script slipped into the card never runs', { skip }, async () => {
  const build = builder()
  const fields = { title: 'Checklist', items: 'One\n{{@ascii.box style=rounded text="Two"}}\nThree' }
  const opts = { width: 1080, height: 1080 }
  const light = await build({ template: 'list', theme: 'light', fields })
  const dark = await build({ template: 'list', theme: 'dark', fields })
  const lightPng = await render.htmlToPng(light.html, opts)
  assert.ok(!lightPng.equals(await render.htmlToPng(dark.html, opts)))
  // Defence in depth: even an injected inline script is refused by the card's Content-Security-Policy
  const injected = light.html.replace('</main>', '</main><script>document.body.innerHTML = ""; document.body.style.background = "red"</script>')
  assert.ok(lightPng.equals(await render.htmlToPng(injected, opts)))
})
