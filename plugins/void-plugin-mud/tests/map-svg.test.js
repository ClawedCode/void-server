const test = require('node:test')
const assert = require('node:assert/strict')
const { renderProgressiveMapSVG } = require('../server/engine/map-svg-renderer')

const level = (name) => ({
  gridSize: { w: 40, h: 40 },
  areas: {
    R1: { name, type: 'start', rect: { x: 2, y: 2, w: 8, h: 8 }, floor: 0, metadata: { encounters: [{ id: 'rat', defeated: false }] } },
    R2: { name: 'Hall', type: 'normal', rect: { x: 14, y: 2, w: 8, h: 8 }, floor: 0, metadata: {} }
  },
  corridors: [],
  navigation: { R1: { east: 'R2' }, R2: { west: 'R1' } }
})

test('map-svg escapes area names', () => {
  for (const name of ['<script>', '<script>alert(1)</script> & more words here']) {
    for (const options of [{}, { paper: true }, { encounterIcon: '<img src=x>' }]) {
      const { svg, legendHtml } = renderProgressiveMapSVG(level(name), 1, 'R1', options)
      const out = svg + (legendHtml || '')
      assert.ok(!out.includes('<script>'), 'raw <script> must not appear')
      assert.ok(!out.includes('<img'), 'raw <img> must not appear')
    }
  }
  const { svg } = renderProgressiveMapSVG(level('<script>'), 1, 'R1')
  assert.ok(svg.includes('&lt;script&gt;'))
})

test('map-svg renders without map data', () => {
  assert.match(renderProgressiveMapSVG(null, 1, 'R1'), /No map data/)
})
