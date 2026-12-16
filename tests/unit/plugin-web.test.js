// The `web` plugin capability: present only when declared, a User-Agent naming the plugin and no other headers,
// text answers only, decoded by charset, limits checked, fetch errors as HttpErrors with codes, and a per-plugin rate.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { buildPluginContext } = require('../../server/plugin-loader')
const { createPluginWeb, PER_MINUTE } = require('../../server/services/plugin-api/plugin-web')
const { SafeFetchError } = require('../../server/lib/safe-fetch')
const { tmpDir } = require('./helpers/tmp-dir')

const answer = (overrides = {}) => ({ ok: true, status: 200, url: 'https://docs.example.org/a', contentType: 'text/html; charset=utf-8', etag: null, lastModified: null, body: Buffer.from('<p>hi</p>'), ...overrides })
const quiet = () => {}

test('ctx.services.web exists only when the manifest declares it', (t) => {
  const dataRoot = tmpDir('plugin-web-', t)
  const context = (capabilities) => buildPluginContext({
    manifest: { name: 'void-plugin-x', capabilities },
    pluginName: 'void-plugin-x',
    mountPath: '/x',
    core: { dataRoot, express, appVersion: '9.9.9', safeFetch: async () => answer() }
  })
  assert.equal(context([]).services.web, undefined)
  const { web } = context(['web']).services
  assert.equal(typeof web.fetch, 'function')
  assert.equal(web.userAgent, 'void-server/9.9.9 (x plugin; +https://github.com/ClawedCode/void-server)')
})

test('sends only the User-Agent and accept headers, with the limits asked for, and decodes the text', async () => {
  const calls = []
  const web = createPluginWeb('void-plugin-knowledge', { version: '1.0.0', log: quiet, safeFetch: async (url, options) => { calls.push({ url, options }); return answer() } })
  const out = await web.fetch('https://docs.example.org/a', { accept: 'text/html', maxBytes: 1000, timeoutMs: 5000 })
  assert.equal(out.text, '<p>hi</p>')
  assert.equal(out.body, undefined, 'no raw bytes')
  assert.deepEqual(calls[0].options.headers, { 'user-agent': 'void-server/1.0.0 (knowledge plugin; +https://github.com/ClawedCode/void-server)', accept: 'text/html' })
  assert.equal(calls[0].options.maxBytes, 1000)
  assert.equal(calls[0].options.timeoutMs, 5000)
})

test('decodes a declared charset and falls back to utf-8 for one Node does not know', async () => {
  const latin = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => answer({ contentType: 'text/plain; charset=iso-8859-1', body: Buffer.from([0x63, 0x61, 0x66, 0xe9]) }) })
  assert.equal((await latin.fetch('https://a.example/')).text, 'café')
  const odd = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => answer({ contentType: 'text/plain; charset=nonsense', body: Buffer.from('plain') }) })
  assert.equal((await odd.fetch('https://a.example/')).text, 'plain')
})

test('refuses answers that are not text, but passes an HTTP error status through', async () => {
  const image = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => answer({ contentType: 'image/png' }) })
  await assert.rejects(image.fetch('https://a.example/'), (err) => err.status === 415 && err.code === 'unsupported-type')
  for (const type of ['application/json', 'application/ld+json', 'application/xhtml+xml', 'application/atom+xml', 'text/markdown']) {
    const ok = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => answer({ contentType: type }) })
    assert.equal((await ok.fetch('https://a.example/')).ok, true, type)
  }
  const missing = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => answer({ ok: false, status: 404, contentType: 'image/png' }) })
  const out = await missing.fetch('https://a.example/')
  assert.equal(out.ok, false)
  assert.equal(out.status, 404)
})

test('turns fetch errors into HttpErrors with their codes', async () => {
  for (const [code, status] of [['invalid-url', 400], ['refused', 403], ['redirect-refused', 403], ['too-large', 413], ['timeout', 504], ['network', 502], ['too-many-redirects', 502]]) {
    const web = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => { throw new SafeFetchError(code, `because ${code}`) } })
    await assert.rejects(web.fetch('https://a.example/'), (err) => err.status === status && err.code === code && err.message === `because ${code}`, code)
  }
})

test('checks its arguments before fetching', async () => {
  let fetched = 0
  const web = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async () => { fetched++; return answer() } })
  await assert.rejects(web.fetch(42), (err) => err.status === 400)
  await assert.rejects(web.fetch('https://a.example/' + 'x'.repeat(3000)), (err) => err.status === 400)
  await assert.rejects(web.fetch('https://a.example/', { accept: 'text/html\r\nCookie: x' }), (err) => err.status === 400)
  await assert.rejects(web.fetch('https://a.example/', { maxBytes: 6 * 1024 * 1024 }), (err) => err.status === 400)
  await assert.rejects(web.fetch('https://a.example/', { timeoutMs: 60_000 }), (err) => err.status === 400)
  for (const redirectHosts of [[], 'a.example', ['localhost'], ['a.example/x'], Array(11).fill('a.example')]) {
    await assert.rejects(web.fetch('https://a.example/', { redirectHosts }), (err) => err.status === 400, JSON.stringify(redirectHosts))
  }
  assert.equal(fetched, 0)
})

test('passes redirectHosts through to the fetch', async () => {
  const calls = []
  const web = createPluginWeb('void-plugin-x', { log: quiet, safeFetch: async (url, options) => { calls.push(options); return answer() } })
  await web.fetch('https://a.example/', { redirectHosts: ['*.wikipedia.org', '[2001:db8::1]'] })
  await web.fetch('https://a.example/')
  assert.deepEqual(calls[0].redirectHosts, ['*.wikipedia.org', '[2001:db8::1]'])
  assert.equal(calls[1].redirectHosts, undefined)
})

test('allows each plugin a bounded number of fetches a minute and at a time', async () => {
  let now = 0
  const web = createPluginWeb('void-plugin-x', { log: quiet, now: () => now, safeFetch: async () => answer() })
  for (let i = 0; i < PER_MINUTE; i++) await web.fetch('https://a.example/')
  await assert.rejects(web.fetch('https://a.example/'), (err) => err.status === 429 && err.code === 'rate-limited')
  now += 60_000
  await web.fetch('https://a.example/')

  const pending = []
  const slow = createPluginWeb('void-plugin-y', { log: quiet, safeFetch: () => new Promise(resolve => pending.push(resolve)) })
  const running = Array.from({ length: 4 }, () => slow.fetch('https://a.example/'))
  await assert.rejects(slow.fetch('https://a.example/'), (err) => err.status === 429)
  pending.forEach(resolve => resolve(answer()))
  await Promise.all(running)
  pending.length = 0
  const again = slow.fetch('https://a.example/')
  pending.forEach(resolve => resolve(answer()))
  await again
})

test('a secret URL is logged by its host only', async () => {
  const lines = []
  const log = (...args) => lines.push(args)
  const web = createPluginWeb('void-plugin-x', { log, safeFetch: async (url) => answer({ url }) })
  await web.fetch('https://calendar.example.org/ical/private-0123456789abcdef/basic.ics', { secretUrl: true })
  await web.fetch('https://example.org/page')
  assert.equal(lines[0][1], 'https://calendar.example.org/')
  assert.equal(lines[1][1], 'https://example.org/page')
})
