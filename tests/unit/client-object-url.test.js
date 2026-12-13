const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/object-url.js')

// Object URLs counted instead of created, so the test can check each one is revoked
const fakeUrls = () => {
  const live = new Set()
  let n = 0
  return {
    live,
    createObjectURL: () => { const url = `blob:test/${++n}`; live.add(url); return url },
    revokeObjectURL: (url) => live.delete(url)
  }
}

const reply = (status, body = 'bytes') => new Response(status === 204 ? null : body, { status })
const settle = () => new Promise(resolve => setImmediate(resolve))

test('loadObjectUrl fetches the path into an object URL and revokes it on cleanup', async () => {
  const { loadObjectUrl } = await load()
  const urls = fakeUrls()
  const paths = []
  const got = []
  const cleanup = loadObjectUrl('/api/media/renders/r1/file', {
    fetch: async (path) => { paths.push(path); return reply(200) },
    onUrl: (url) => got.push(url),
    onError: () => assert.fail('no error expected'),
    urls
  })
  await settle()
  assert.deepEqual(paths, ['/api/media/renders/r1/file'])
  assert.equal(got.length, 1)
  assert.ok(urls.live.has(got[0]))
  cleanup()
  assert.equal(urls.live.size, 0)
})

test('loadObjectUrl reports a failed answer with its status', async () => {
  const { loadObjectUrl } = await load()
  const errors = []
  loadObjectUrl('/api/x', { fetch: async () => reply(404, 'missing'), onUrl: () => assert.fail('no url'), onError: (e) => errors.push(e), urls: fakeUrls() })
  await settle()
  assert.equal(errors.length, 1)
  assert.equal(errors[0].status, 404)
})

test('loadObjectUrl keeps the server\'s JSON error message and body', async () => {
  const { loadObjectUrl } = await load()
  const errors = []
  const answer = new Response(JSON.stringify({ success: false, error: 'Renderer unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } })
  loadObjectUrl('/api/x', { fetch: async () => answer, onUrl: () => assert.fail('no url'), onError: (e) => errors.push(e), urls: fakeUrls() })
  await settle()
  assert.equal(errors[0].message, 'Renderer unavailable')
  assert.equal(errors[0].status, 503)
  assert.equal(errors[0].data.error, 'Renderer unavailable')
})

test('loadObjectUrl stays silent and creates nothing once cleaned up before the file arrives', async () => {
  const { loadObjectUrl } = await load()
  const urls = fakeUrls()
  let answer
  const cleanup = loadObjectUrl('/api/x', {
    fetch: () => new Promise(resolve => { answer = resolve }),
    onUrl: () => assert.fail('no url after cleanup'),
    onError: () => assert.fail('no error after cleanup'),
    urls
  })
  cleanup()
  answer(reply(200))
  await settle()
  assert.equal(urls.live.size, 0)
})

test('loadObjectUrl without onError ignores a network failure', async () => {
  const { loadObjectUrl } = await load()
  loadObjectUrl('/api/x', { fetch: async () => { throw new TypeError('offline') }, onUrl: () => assert.fail('no url'), urls: fakeUrls() })
  await settle()
})
