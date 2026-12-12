const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { createPlayerService, MAX_LEVEL, MAX_XP } = require('../server/services/player-service')
const { createPlayersRouter } = require('../server/routes/players')
require('./support/core-lib')

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-png')])
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jfif')])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')])

const makeService = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-players-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dirs = { root, playersDir: path.join(root, 'players'), avatarsDir: path.join(root, 'avatars') }
  return { service: createPlayerService({ dirs }), dirs }
}

test('players: create, get, list, update, remove', async (t) => {
  const { service } = makeService(t)
  const created = await service.create({ id: 'zed', name: ' Zed ', handle: '@zed', personaPrompt: 'bold' })
  assert.equal(created.name, 'Zed')
  assert.equal(created.level, 1)
  assert.deepEqual(created.record, { gamesPlayed: 0, victories: 0, deaths: 0, lastPlayed: null })
  assert.equal(created.avatar, null)
  assert.equal('wallet' in created, false)

  assert.equal((await service.get('zed')).handle, '@zed')
  await service.create({ id: 'amy', name: 'Amy' })
  assert.deepEqual((await service.list()).map(p => p.id), ['amy', 'zed'])

  const updated = await service.update('zed', { name: 'Zedd', id: 'other', avatar: '../x.png', record: { gamesPlayed: 99 } })
  assert.equal(updated.name, 'Zedd')
  assert.equal(updated.id, 'zed')
  assert.equal(updated.avatar, null)
  assert.equal(updated.record.gamesPlayed, 0)

  await assert.rejects(service.create({ id: 'zed', name: 'Dup' }), { status: 409 })
  await assert.rejects(service.create({ id: 'nameless' }), { status: 400 })
  await assert.rejects(service.update('ghost', { name: 'x' }), { status: 404 })

  assert.deepEqual(await service.remove('zed'), { success: true })
  await assert.rejects(service.get('zed'), { status: 404 })
  await assert.rejects(service.remove('zed'), { status: 404 })
})

test('players: list is empty before anything is saved', async (t) => {
  assert.deepEqual(await makeService(t).service.list(), [])
})

test('players: get rejects unsafe ids and prototype names are just missing', async (t) => {
  const { service } = makeService(t)
  await assert.rejects(service.get('../x'), { status: 400 })
  await assert.rejects(service.get('constructor'), { status: 404 })
  await assert.rejects(service.create({ id: '../evil', name: 'x' }), { status: 400 })
})

test('players: setAvatar accepts png/jpeg/webp and avatarDataUri returns a data URI', async (t) => {
  const { service, dirs } = makeService(t)
  await service.create({ id: 'zed', name: 'Zed' })
  assert.equal(await service.avatarDataUri('zed'), null)

  const withPng = await service.setAvatar('zed', { dataBase64: PNG.toString('base64'), mimeType: 'image/png' })
  assert.equal(withPng.avatar, 'zed.png')
  assert.equal(await service.avatarDataUri('zed'), `data:image/png;base64,${PNG.toString('base64')}`)

  const withJpeg = await service.setAvatar('zed', { dataBase64: JPEG.toString('base64'), mimeType: 'image/jpeg' })
  assert.equal(withJpeg.avatar, 'zed.jpg')
  assert.deepEqual(fs.readdirSync(dirs.avatarsDir), ['zed.jpg'])

  const withWebp = await service.setAvatar('zed', { dataBase64: WEBP.toString('base64'), mimeType: 'image/webp' })
  assert.equal(withWebp.avatar, 'zed.webp')

  await service.remove('zed')
  assert.deepEqual(fs.readdirSync(dirs.avatarsDir), [])
})

test('players: setAvatar rejects >2MB', async (t) => {
  const { service } = makeService(t)
  await service.create({ id: 'zed', name: 'Zed' })
  const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])
  await assert.rejects(service.setAvatar('zed', { dataBase64: big.toString('base64'), mimeType: 'image/png' }), { status: 400, message: /2 MB/ })
  assert.equal((await service.get('zed')).avatar, null)
})

test('players: setAvatar rejects mismatched magic bytes (html renamed .png)', async (t) => {
  const { service, dirs } = makeService(t)
  await service.create({ id: 'zed', name: 'Zed' })
  const html = Buffer.from('<html><script>alert(1)</script></html>').toString('base64')
  await assert.rejects(service.setAvatar('zed', { dataBase64: html, mimeType: 'image/png' }), { status: 400 })
  await assert.rejects(service.setAvatar('zed', { dataBase64: PNG.toString('base64'), mimeType: 'image/jpeg' }), { status: 400 })
  await assert.rejects(service.setAvatar('zed', { dataBase64: 'not base64!!', mimeType: 'image/png' }), { status: 400 })
  await assert.rejects(service.setAvatar('zed', { mimeType: 'image/png' }), { status: 400 })
  await assert.rejects(service.setAvatar('ghost', { dataBase64: PNG.toString('base64'), mimeType: 'image/png' }), { status: 404 })
  assert.equal(fs.existsSync(dirs.avatarsDir), false)
})

test('players: recordResult counts games, awards xp and levels up', async (t) => {
  const { service } = makeService(t)
  await service.create({ id: 'zed', name: 'Zed', stats: { strength: 12, dexterity: 10, wisdom: 10, charisma: 10 } })
  const won = await service.recordResult('zed', { victory: true, xp: 250 })
  assert.equal(won.record.gamesPlayed, 1)
  assert.equal(won.record.victories, 1)
  assert.ok(won.record.lastPlayed)
  assert.equal(won.level, 2)
  assert.equal(won.xp, 150)
  assert.equal(won.stats.strength, 13)
  const lost = await service.recordResult('zed', { victory: false })
  assert.equal(lost.record.deaths, 1)
  assert.equal(lost.record.gamesPlayed, 2)
  await assert.rejects(service.recordResult('ghost', { victory: true }), { status: 404 })
})

test('players: huge xp is clamped and levelling stops at the cap promptly', { timeout: 30_000 }, async (t) => {
  const { service, dirs } = makeService(t)
  const created = await service.create({ id: 'zed', name: 'Zed', level: 1e30, xp: 1e30 })
  assert.equal(created.level, MAX_LEVEL)
  assert.equal(created.xp, MAX_XP)
  const reset = await service.update('zed', { level: 0, xp: -5 })
  assert.equal(reset.level, 1)
  assert.equal(reset.xp, MAX_XP)

  // Resolving at all is the guarantee (unclamped levelling would loop for ages); the test timeout catches a hang
  const won = await service.recordResult('zed', { victory: true, xp: 1e30 })
  assert.ok(won.level > 1 && won.level <= MAX_LEVEL)
  assert.ok(won.xp >= 0 && won.xp <= MAX_XP)

  // A hand-edited file with absurd values is bounded too
  const file = path.join(dirs.playersDir, 'zed.json')
  fs.writeFileSync(file, JSON.stringify({ ...won, level: 1, xp: 1e30 }))
  const capped = await service.recordResult('zed', { victory: true, xp: 1e30 })
  // MAX_XP pays for levels 1..98 (485100 xp); the remainder stays as xp at the level cap
  assert.equal(capped.level, MAX_LEVEL)
  assert.equal(capped.xp, MAX_XP - 485100)
})

test('players routes: CRUD and avatar upload/serve with nosniff', async (t) => {
  const { service } = makeService(t)
  const asyncRoute = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next)
  const events = []
  const router = express.Router()
  router.use(express.json({ limit: '4mb' }))
  router.use('/players', createPlayersRouter({ express, service, asyncRoute, broadcast: (e, p) => events.push([e, p]) }))
  const app = express()
  app.use('/api/mud', router)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/mud/players`
  const call = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }

  assert.equal((await call('POST', '', { id: 'zed', name: 'Zed' })).status, 200)
  assert.equal((await call('GET', '')).body.players.length, 1)
  assert.equal((await call('PUT', '/zed', { name: 'Zedd' })).body.name, 'Zedd')
  assert.equal((await call('GET', '/..%2Fx')).status, 400)
  assert.equal((await call('GET', '/ghost')).status, 404)

  const missing = await fetch(`${base}/zed/avatar`)
  assert.equal(missing.status, 404)

  const up = await call('PUT', '/zed/avatar', { dataBase64: PNG.toString('base64'), mimeType: 'image/png' })
  assert.equal(up.body.avatar, 'zed.png')
  assert.equal((await call('PUT', '/zed/avatar', { dataBase64: Buffer.from('<html>').toString('base64'), mimeType: 'image/png' })).status, 400)

  const served = await fetch(`${base}/zed/avatar`)
  assert.equal(served.status, 200)
  assert.equal(served.headers.get('content-type'), 'image/png')
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), PNG)

  assert.equal((await call('DELETE', '/zed')).body.success, true)
  assert.deepEqual(events.map(e => e[0]), ['player:created', 'player:updated', 'player:updated', 'player:deleted'])
})
