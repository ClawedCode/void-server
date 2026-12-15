// server/lib/safe-fetch.js: the SSRF-safe GET behind the `web` plugin capability. A loopback HTTP server stands in
// for the web; a fake resolver maps test names to it, and only that loopback address is "public" here.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const zlib = require('zlib')
const { createSafeFetch, SafeFetchError } = require('../../server/lib/safe-fetch')

let server = null
let port = 0
const hits = []

const routes = {
  '/page': (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: '"v1"' }); res.end('<p>hello</p>') },
  '/gzip': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync('zipped text')) },
  '/br': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'br' }); res.end(zlib.brotliCompressSync('brotli text')) },
  '/bomb': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(Buffer.alloc(5_000_000, 'a'))) },
  '/declared-big': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '999999' }); res.end('x') },
  '/streamed-big': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write(Buffer.alloc(3000, 'b')); res.end(Buffer.alloc(3000, 'b')) },
  '/odd-encoding': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'compress' }); res.end('x') },
  '/redirect': (req, res) => { res.writeHead(302, { location: `http://docs.test:${port}/page` }); res.end() },
  '/redirect-private': (req, res) => { res.writeHead(301, { location: 'http://10.0.0.1/admin' }); res.end() },
  '/redirect-internal-name': (req, res) => { res.writeHead(301, { location: `http://internal.test:${port}/page` }); res.end() },
  '/loop': (req, res) => { res.writeHead(302, { location: '/loop' }); res.end() },
  '/missing': (req, res) => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not here') },
  '/hang': () => {}
}

test.before(async () => {
  server = http.createServer((req, res) => {
    hits.push({ path: req.url, headers: req.headers })
    const handler = routes[req.url]
    if (handler) handler(req, res)
    else { res.writeHead(500); res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
})

test.after(() => { server.closeAllConnections(); server.close() })

// docs.test resolves to the loopback server; internal.test to a private address
const lookup = (hostname, options, callback) => {
  const address = hostname === 'docs.test' ? '127.0.0.1' : hostname === 'internal.test' ? '10.1.2.3' : null
  if (!address) return callback(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))
  return callback(null, [{ address, family: 4 }])
}
const { safeFetch } = createSafeFetch({ lookup, isAllowedAddress: (ip) => ip === '127.0.0.1', defaultPortsOnly: false })
const url = (path) => `http://docs.test:${port}${path}`
const failsWith = (code) => (err) => err instanceof SafeFetchError && err.code === code

test('fetches a page with its type, etag and the headers asked for', async () => {
  const out = await safeFetch(url('/page'), { headers: { 'user-agent': 'void-server test' } })
  assert.equal(out.ok, true)
  assert.equal(out.status, 200)
  assert.equal(out.url, url('/page'))
  assert.equal(out.contentType, 'text/html; charset=utf-8')
  assert.equal(out.etag, '"v1"')
  assert.equal(out.body.toString(), '<p>hello</p>')
  assert.equal(hits.at(-1).headers['user-agent'], 'void-server test')
})

test('decodes gzip and br answers', async () => {
  assert.equal((await safeFetch(url('/gzip'))).body.toString(), 'zipped text')
  assert.equal((await safeFetch(url('/br'))).body.toString(), 'brotli text')
})

test('an HTTP error status is a result, not a rejection', async () => {
  const out = await safeFetch(url('/missing'))
  assert.equal(out.ok, false)
  assert.equal(out.status, 404)
})

test('refuses anything but a public http(s) URL before connecting', async () => {
  const strict = createSafeFetch({ lookup }).safeFetch
  const before = hits.length
  for (const [target, code] of [
    ['not a url', 'invalid-url'],
    ['ftp://docs.test/file', 'invalid-url'],
    ['file:///etc/passwd', 'invalid-url'],
    ['http://user:pass@example.org/', 'invalid-url'],
    ['http://127.0.0.1/', 'refused'],
    ['http://localhost/', 'refused'],
    ['http://169.254.169.254/latest/meta-data/', 'refused'],
    ['http://[::1]/', 'refused'],
    ['http://[::ffff:10.0.0.1]/', 'refused'],
    ['http://0x7f.1/', 'refused'],
    ['http://printer.local/', 'refused'],
    ['http://intranet/', 'refused'],
    ['https://example.org:8443/', 'refused']
  ]) {
    await assert.rejects(strict(target), failsWith(code), target)
  }
  assert.equal(hits.length, before, 'nothing was requested')
})

test('refuses a public-looking name that resolves to a private address, in the connection\'s own lookup', async () => {
  const before = hits.length
  await assert.rejects(safeFetch(`http://internal.test:${port}/page`), failsWith('refused'))
  const strict = createSafeFetch({ lookup: (h, o, cb) => cb(null, [{ address: '93.184.215.14', family: 4 }, { address: '127.0.0.1', family: 4 }]) }).safeFetch
  await assert.rejects(strict('http://mixed.example/'), failsWith('refused'), 'one private address among public ones is enough to refuse')
  assert.equal(hits.length, before)
})

test('follows redirects, checking every hop', async () => {
  const out = await safeFetch(url('/redirect'))
  assert.equal(out.status, 200)
  assert.equal(out.url, url('/page'))
  await assert.rejects(safeFetch(url('/redirect-private')), failsWith('refused'))
  await assert.rejects(safeFetch(url('/redirect-internal-name')), failsWith('refused'))
  await assert.rejects(safeFetch(url('/loop')), failsWith('too-many-redirects'))
})

test('stops at the size cap, declared, streamed or decompressed', async () => {
  await assert.rejects(safeFetch(url('/declared-big'), { maxBytes: 1000 }), failsWith('too-large'))
  await assert.rejects(safeFetch(url('/streamed-big'), { maxBytes: 4000 }), failsWith('too-large'))
  await assert.rejects(safeFetch(url('/bomb'), { maxBytes: 100_000 }), failsWith('too-large'))
  assert.equal((await safeFetch(url('/streamed-big'), { maxBytes: 6000 })).body.length, 6000)
})

test('refuses an encoding it cannot decode, and times out as a whole', async () => {
  await assert.rejects(safeFetch(url('/odd-encoding')), failsWith('unsupported-encoding'))
  await assert.rejects(safeFetch(url('/hang'), { timeoutMs: 200 }), failsWith('timeout'))
})

test('an unknown host is a network error that names no address', async () => {
  await assert.rejects(safeFetch(`http://nowhere.test:${port}/`), (err) => failsWith('network')(err) && !/nowhere/.test(err.message))
})

test('redirectHosts holds redirects to the named hosts', async () => {
  const out = await safeFetch(url('/redirect'), { redirectHosts: ['docs.test'] })
  assert.equal(out.status, 200)
  assert.ok((await safeFetch(url('/redirect'), { redirectHosts: ['*.test'] })).ok)
  await assert.rejects(safeFetch(url('/redirect'), { redirectHosts: ['other.test', '*.docs.test'] }), failsWith('redirect-refused'))
})
