const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const { findChrome } = require('../../server/services/chrome-finder')
const render = require('../../server/services/render-service')

const chromiumAvailable = !!findChrome()

test.after(() => render.close())

test('chromiumLaunchArgs sandbox only in container', () => {
  assert.ok(render.chromiumLaunchArgs({ VOID_IN_CONTAINER: '1' }).includes('--no-sandbox'))
  assert.ok(!render.chromiumLaunchArgs({}).includes('--no-sandbox'))
  assert.ok(!render.chromiumLaunchArgs({ VOID_IN_CONTAINER: '0' }).includes('--no-sandbox'))
})

test('htmlToPng returns PNG of requested size', { skip: !chromiumAvailable }, async () => {
  const png = await render.htmlToPng('<html><body style="background:#123">hi</body></html>')
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
  assert.equal(png.readUInt32BE(16), 1080)
  assert.equal(png.readUInt32BE(20), 1350)
})

test('htmlToPng blocks network and local files', { skip: !chromiumAvailable }, async (t) => {
  let hits = 0
  const server = http.createServer((req, res) => { hits++; res.end('x') })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address()
  const url = `http://127.0.0.1:${port}`
  const file = `file://${fs.realpathSync(__filename)}`
  await render.htmlToPng(
    `<img src="${url}/x"><link rel="stylesheet" href="${url}/s.css"><iframe src="${file}"></iframe>` +
    `<div style="background:url(${url}/bg.png)">x</div>`,
    { width: 200, height: 200 }
  )
  assert.equal(hits, 0)
})
