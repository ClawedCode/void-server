// Image generation storage: data/imagegen/images/<id>.<ext> plus a <id>.json sidecar, bytes stored as returned.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createImageStore } = require('../../server/services/imagegen/store')
const { tinyPng } = require('./helpers/fake-http')

const makeStore = (t, options = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagegen-store-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let clock = Date.parse('2026-12-01T10:00:00Z')
  return { dir, store: createImageStore({ dir, now: () => new Date(clock++), ...options }) }
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body with Exif and C2PA bytes'), Buffer.from([0xff, 0xd9])])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 rest')])

test('save writes the bytes unchanged and a sidecar with the generator, params and sha256', async (t) => {
  const { dir, store } = makeStore(t)
  const png = tinyPng()
  const saved = await store.save(png, { adapter: 'http-sd', model: 'm1', prompt: 'a cube', seed: 9, params: { width: 4, height: 4 } })
  assert.match(saved.id, /^[A-Za-z0-9_-]+$/)
  assert.equal(saved.mime, 'image/png')
  assert.equal(saved.bytes, png.length)
  assert.equal(saved.sha256, crypto.createHash('sha256').update(png).digest('hex'))
  assert.equal(saved.createdAt, '2026-12-01T10:00:00.000Z')
  assert.equal(saved.adapter, 'http-sd')
  assert.ok(fs.readFileSync(path.join(dir, `${saved.id}.png`)).equals(png))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, `${saved.id}.json`), 'utf8')), saved)
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${saved.id}.json`, `${saved.id}.png`], 'no temp files left')

  const jpeg = await store.save(JPEG, { adapter: 'comfy' })
  assert.equal(jpeg.mime, 'image/jpeg')
  assert.ok(fs.readFileSync(path.join(dir, `${jpeg.id}.jpg`)).equals(JPEG), 'metadata segments are kept as returned')
  assert.equal((await store.save(WEBP, {})).mime, 'image/webp')
})

test('only PNG, JPEG and WebP are accepted, up to the size cap', async (t) => {
  const { dir, store } = makeStore(t, { maxBytes: 1024 })
  await assert.rejects(store.save(Buffer.from('GIF89a........'), {}), /PNG, JPEG or WebP/)
  await assert.rejects(store.save(Buffer.from('<svg/>'), {}), /PNG, JPEG or WebP/)
  await assert.rejects(store.save(Buffer.concat([tinyPng(), Buffer.alloc(2048)]), {}), /larger than/)
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('list is newest first; get, read and remove work by id; bad ids are refused', async (t) => {
  const { store } = makeStore(t)
  const a = await store.save(tinyPng(), { prompt: 'a' })
  const b = await store.save(tinyPng(), { prompt: 'b' })
  const c = await store.save(tinyPng(), { prompt: 'c' })
  assert.deepEqual((await store.list()).map(i => i.prompt), ['c', 'b', 'a'])
  assert.deepEqual((await store.list({ limit: 2 })).map(i => i.id), [c.id, b.id])
  assert.equal((await store.get(a.id)).prompt, 'a')
  const file = await store.read(b.id)
  assert.equal(file.mime, 'image/png')
  assert.ok(file.buffer.equals(tinyPng()))
  assert.equal(await store.remove(b.id), true)
  assert.equal(await store.remove(b.id), false)
  assert.equal(await store.get(b.id), null)
  assert.equal(await store.read(b.id), null)
  assert.deepEqual((await store.list()).map(i => i.id), [c.id, a.id])
  await assert.rejects(store.get('../secrets'), err => err.status === 400)
  await assert.rejects(store.remove('a/b'), err => err.status === 400)
})

test('a missing directory lists as empty; a corrupt sidecar is skipped', async (t) => {
  const { dir, store } = makeStore(t)
  assert.deepEqual(await createImageStore({ dir: path.join(dir, 'nope') }).list(), [])
  const ok = await store.save(tinyPng(), {})
  fs.writeFileSync(path.join(dir, 'broken.json'), '{ nope')
  assert.deepEqual((await store.list()).map(i => i.id), [ok.id])
})
