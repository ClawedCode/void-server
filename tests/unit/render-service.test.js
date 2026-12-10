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

test('htmlToPng runs inline scripts', { skip: !chromiumAvailable }, async () => {
  const opts = { width: 200, height: 200 }
  const plain = await render.htmlToPng('<body style="background:#fff"></body>', opts)
  const scripted = await render.htmlToPng(
    '<body style="background:#fff"><script>document.body.style.background="#f00"</script></body>', opts)
  assert.ok(!plain.equals(scripted))
})

test('htmlToPng scripts cannot reach the network', { skip: !chromiumAvailable }, async (t) => {
  let hits = 0
  const server = http.createServer((req, res) => { hits++; res.end('x') })
  server.on('upgrade', (req, socket) => { hits++; socket.destroy() })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address()
  const url = `http://127.0.0.1:${port}`
  const script = `
    fetch('${url}/f').catch(() => {});
    const x = new XMLHttpRequest(); x.open('GET', '${url}/x'); x.send();
    try { new WebSocket('ws://127.0.0.1:${port}/ws') } catch (e) {}
    new Image().src = '${url}/i';
    navigator.sendBeacon('${url}/b', 'x');
  `
  await render.htmlToPng(`<body><script>${script}</script></body>`, { width: 200, height: 200, delayMs: 300 })
  assert.equal(hits, 0)
})
