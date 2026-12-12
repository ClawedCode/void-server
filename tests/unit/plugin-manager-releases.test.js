const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { Readable } = require('stream')
const { downloadFile, fetchLatestVersion } = require('../../server/services/plugin-manager/releases')

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-releases-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Fake fetch: every call is recorded and answered by `respond`; nothing reaches the network
const fakeFetch = (t, respond) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options })
    return respond(url, options)
  })
  return calls
}

test('downloadFile streams the body to disk with a deadline', async (t) => {
  const dest = path.join(tmp(t), 'plugin.zip')
  const calls = fakeFetch(t, () => new Response('zip bytes'))
  assert.deepEqual(await downloadFile('https://example.com/p.zip', dest), { success: true })
  assert.equal(fs.readFileSync(dest, 'utf8'), 'zip bytes')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
})

test('downloadFile refuses non-http URLs, HTTP errors, oversized and stalled bodies', async (t) => {
  const dir = tmp(t)
  const dest = path.join(dir, 'plugin.zip')

  fakeFetch(t, (url) => {
    if (url.endsWith('/missing.zip')) return new Response('nope', { status: 404, statusText: 'Not Found' })
    if (url.endsWith('/declared.zip')) return new Response('x', { headers: { 'content-length': '999999' } })
    if (url.endsWith('/big.zip')) return { status: 200, headers: new Headers(), body: Readable.from([Buffer.alloc(64), Buffer.alloc(64)]) }
    if (url.endsWith('/stall.zip')) return { status: 200, headers: new Headers(), body: new Readable({ read () {} }) }
    throw new TypeError('fetch failed')
  })

  assert.match((await downloadFile('file:///etc/passwd', dest)).error, /http/)
  assert.equal((await downloadFile('https://example.com/missing.zip', dest)).error, 'HTTP 404: Not Found')
  assert.match((await downloadFile('https://example.com/declared.zip', dest, { maxBytes: 100 })).error, /larger than 100 bytes/)
  assert.match((await downloadFile('https://example.com/big.zip', dest, { maxBytes: 100 })).error, /larger than 100 bytes/)
  assert.equal(fs.existsSync(dest), false, 'a partial download is removed')
  const stalled = await downloadFile('https://example.com/stall.zip', dest, { timeoutMs: 50 })
  assert.equal(stalled.success, false)
  assert.equal(fs.existsSync(dest), false)
  assert.equal((await downloadFile('https://example.com/offline.zip', dest)).error, 'Download error: fetch failed')
})

test('fetchLatestVersion reads the tag and survives bad or oversized responses', async (t) => {
  const bodies = {
    good: () => new Response(JSON.stringify({ tag_name: 'v1.4.2', html_url: 'https://github.com/o/good/releases/v1.4.2' })),
    garbled: () => new Response('<html>not json'),
    huge: () => new Response('x'.repeat(1024 * 1024 + 1)),
    none: () => new Response('{}', { status: 404 }),
    offline: () => { throw new TypeError('fetch failed') }
  }
  const calls = fakeFetch(t, (url) => bodies[url.split('/')[5]]())

  const good = await fetchLatestVersion('https://github.com/o/good')
  assert.equal(good.success, true)
  assert.equal(good.version, '1.4.2')
  assert.equal(calls[0].url, 'https://api.github.com/repos/o/good/releases/latest')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  assert.equal((await fetchLatestVersion('git@github.com:o/garbled.git')).error, 'GitHub API returned invalid JSON')
  assert.match((await fetchLatestVersion('https://github.com/o/huge')).error, /larger than/)
  assert.equal((await fetchLatestVersion('https://github.com/o/none')).error, 'No releases found')
  assert.equal((await fetchLatestVersion('https://github.com/o/offline')).error, 'fetch failed')
  assert.equal((await fetchLatestVersion('https://example.com/o/x')).error, 'Could not parse GitHub URL')
})

// Runs last in this file: the backoff is module state
test('a rate-limited lookup backs off without calling GitHub again', async (t) => {
  const calls = fakeFetch(t, () => new Response('{}', { status: 403 }))
  assert.equal((await fetchLatestVersion('https://github.com/o/a')).rateLimited, true)
  assert.equal((await fetchLatestVersion('https://github.com/o/b')).rateLimited, true)
  assert.equal(calls.length, 1)
})
