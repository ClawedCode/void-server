// A local HTTP server for tests that stand in for a remote API: 127.0.0.1, an ephemeral port, closed after the test.
// handler(request, res) gets { method, url, path, query, headers, body } (body parsed as JSON when it is JSON).
const http = require('http')
const { encodePng } = require('../../../server/lib/media-quality/png')

const parseBody = (raw) => {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

const startFakeServer = async (t, handler) => {
  const requests = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const url = new URL(req.url, 'http://fake')
    const entry = {
      method: req.method,
      url: req.url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: parseBody(Buffer.concat(chunks).toString('utf8'))
    }
    requests.push(entry)
    await handler(entry, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  return { base: `http://127.0.0.1:${server.address().port}`, requests, server }
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// A small solid-colour PNG made in memory.
const tinyPng = ({ width = 4, height = 4, rgb = [200, 40, 90] } = {}) => {
  const data = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) data.set(rgb, i * 3)
  return encodePng({ width, height, data })
}

module.exports = { startFakeServer, sendJson, tinyPng }
