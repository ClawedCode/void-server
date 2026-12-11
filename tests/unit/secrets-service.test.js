const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'secrets-')), 'data')
process.env.VOID_DATA_DIR = dataDir

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createSecretsService, createPluginSecrets } = require('../../server/services/secrets-service')
const { createSecretsRoutes } = require('../../server/routes/secrets')
const { createAuditLog } = require('../../server/services/audit-log')
const { buildPluginContext } = require('../../server/plugin-loader')
const { scrub } = require('../../server/lib/scrub')

loadOrCreateKey(dataDir)

let counter = 0
const freshService = () => createSecretsService({ file: path.join(dataDir, `secrets-${counter++}.json`) })
const readFile = (service) => JSON.parse(fs.readFileSync(service.file, 'utf8'))

test('set then get round-trips the value; the file holds only ciphertext', async () => {
  const secrets = freshService()
  const value = 'round-trip value 0001'
  const meta = await secrets.set('API_TOKEN', value, { description: 'For the demo' })
  assert.equal(meta.name, 'API_TOKEN')
  assert.equal(meta.description, 'For the demo')
  assert.equal(await secrets.get('API_TOKEN'), value)
  const raw = fs.readFileSync(secrets.file, 'utf8')
  assert.ok(!raw.includes(value))
  const [record] = readFile(secrets).secrets
  assert.equal(record.name, 'API_TOKEN')
  assert.equal(typeof record.ciphertext, 'string')
  assert.ok(record.createdAt && record.updatedAt)
})

test('the same value encrypts differently each time (random salt and IV)', async () => {
  const secrets = freshService()
  await secrets.set('A', 'same value here 1234')
  await secrets.set('B', 'same value here 1234')
  const [a, b] = readFile(secrets).secrets
  assert.notEqual(a.ciphertext, b.ciphertext)
})

test('a tampered ciphertext fails GCM authentication instead of returning garbage', async () => {
  const secrets = freshService()
  await secrets.set('TAMPER', 'tamper target value 42')
  const data = readFile(secrets)
  const bytes = Buffer.from(data.secrets[0].ciphertext, 'base64')
  bytes[bytes.length - 1] ^= 0x01
  data.secrets[0].ciphertext = bytes.toString('base64')
  fs.writeFileSync(secrets.file, JSON.stringify(data))
  await assert.rejects(secrets.get('TAMPER'), /could not be decrypted/)
})

test('list returns metadata only', async () => {
  const secrets = freshService()
  await secrets.set('ONE', 'list value number one')
  await secrets.set('TWO', 'list value number two', { description: 'second' })
  const list = await secrets.list()
  assert.deepEqual(list.map(s => s.name), ['ONE', 'TWO'])
  for (const item of list) assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'description', 'name', 'updatedAt'])
  assert.ok(!JSON.stringify(list).includes('list value'))
})

test('replacing keeps createdAt, bumps updatedAt and keeps the description unless given', async () => {
  const secrets = freshService()
  const first = await secrets.set('ROTATE', 'first value abcdef', { description: 'kept' })
  await new Promise(resolve => setTimeout(resolve, 5))
  const second = await secrets.set('ROTATE', 'second value abcdef')
  assert.equal(second.createdAt, first.createdAt)
  assert.ok(second.updatedAt > first.updatedAt)
  assert.equal(second.description, 'kept')
  assert.equal(await secrets.get('ROTATE'), 'second value abcdef')
  assert.equal((await secrets.list()).length, 1)
})

test('delete removes a secret and reports whether it existed', async () => {
  const secrets = freshService()
  await secrets.set('GONE', 'delete me please 123')
  assert.equal(await secrets.delete('GONE'), true)
  assert.equal(await secrets.delete('GONE'), false)
  assert.equal(await secrets.get('GONE'), null)
})

test('secrets.json is owner-only (0600)', async () => {
  const secrets = freshService()
  await secrets.set('MODE', 'file mode check value')
  assert.equal(fs.statSync(secrets.file).mode & 0o777, 0o600)
})

test('names and values are validated', async () => {
  const secrets = freshService()
  for (const name of ['', 'a b', '../x', 'a/b', 'x'.repeat(81), 'emoji✨', null]) {
    await assert.rejects(secrets.set(name, 'valid value 1234'), { status: 400 }, String(name))
  }
  for (const value of ['', null, 42, { a: 1 }, 'x'.repeat(64 * 1024 + 1)]) {
    await assert.rejects(secrets.set('OK', value), { status: 400 })
  }
  await assert.rejects(secrets.set('OK', 'fine value 1234', { description: 'd'.repeat(201) }), { status: 400 })
  const meta = await secrets.set('__proto__', 'prototype-safe value')
  assert.equal(meta.name, '__proto__')
  assert.equal(await secrets.get('__proto__'), 'prototype-safe value')
  assert.equal(await secrets.get('constructor'), null)
})

test('values are registered with the scrubber when set or read', async () => {
  const secrets = freshService()
  const value = 'scrub-registration-value-777'
  await secrets.set('SCRUBME', value)
  assert.equal(scrub(`x ${value}`), 'x [redacted:secret]')
})

// ---- plugin namespacing ----

test('plugin secrets are namespaced: <plugin>/<name>', async () => {
  const secrets = freshService()
  const alpha = createPluginSecrets(secrets, 'void-plugin-alpha')
  const beta = createPluginSecrets(secrets, 'void-plugin-beta')
  await secrets.set('TOKEN', 'core token value 0001')
  await alpha.set('TOKEN', 'alpha token value 0002', { description: 'alpha' })

  assert.equal(await alpha.get('TOKEN'), 'alpha token value 0002')
  assert.equal(await beta.get('TOKEN'), null)
  assert.equal(await secrets.get('TOKEN'), 'core token value 0001')
  assert.equal(await secrets.get('void-plugin-alpha/TOKEN'), 'alpha token value 0002')

  assert.deepEqual((await alpha.list()).map(s => s.name), ['TOKEN'])
  assert.deepEqual(await beta.list(), [])
  assert.deepEqual((await secrets.list()).map(s => s.name).sort(), ['TOKEN', 'void-plugin-alpha/TOKEN'])

  assert.equal(await beta.delete('TOKEN'), false)
  assert.equal(await alpha.delete('TOKEN'), true)
  assert.equal(await secrets.get('TOKEN'), 'core token value 0001')
})

test('a plugin cannot reach outside its namespace', async () => {
  const secrets = freshService()
  await secrets.set('CORE', 'core only value 0003')
  await createPluginSecrets(secrets, 'void-plugin-beta').set('MINE', 'beta only value 0004')
  const alpha = createPluginSecrets(secrets, 'void-plugin-alpha')
  for (const name of ['../CORE', 'void-plugin-beta/MINE', '/CORE', 'a/b', '']) {
    await assert.rejects(alpha.get(name), { status: 400 }, name)
    await assert.rejects(alpha.set(name, 'x'.repeat(10)), { status: 400 }, name)
    await assert.rejects(alpha.delete(name), { status: 400 }, name)
  }
})

test('plugin set and delete are audited under the plugin, name only', async () => {
  const auditDir = path.join(dataDir, `audit-plugin-${counter++}`)
  const audit = createAuditLog({ dir: auditDir })
  const alpha = createPluginSecrets(freshService(), 'void-plugin-alpha', { audit })
  await alpha.set('KEY', 'audited plugin value 0005')
  await alpha.delete('KEY')
  const { events } = await audit.list({})
  assert.deepEqual(events.map(e => [e.action, e.target, e.actor.type, e.actor.label]), [
    ['secret.delete', 'void-plugin-alpha/KEY', 'plugin', 'void-plugin-alpha'],
    ['secret.set', 'void-plugin-alpha/KEY', 'plugin', 'void-plugin-alpha']
  ])
  assert.ok(!fs.readdirSync(auditDir).map(f => fs.readFileSync(path.join(auditDir, f), 'utf8')).join('').includes('audited plugin value'))
})

test('the secrets capability gates ctx.services.secrets', async () => {
  const secrets = freshService()
  const core = { dataRoot: dataDir, express, secrets }
  const ctxFor = (manifest) => buildPluginContext({ manifest, pluginName: 'void-plugin-demo', mountPath: '/demo', app: express(), core })

  assert.equal(ctxFor({}).services.secrets, undefined)
  assert.equal(ctxFor({ capabilities: ['ai'] }).services.secrets, undefined)

  const ctx = ctxFor({ capabilities: ['secrets'] })
  for (const fn of ['get', 'set', 'delete', 'list']) assert.equal(typeof ctx.services.secrets[fn], 'function', fn)
  await ctx.services.secrets.set('X', 'capability value 0006')
  assert.equal(await secrets.get('void-plugin-demo/X'), 'capability value 0006')
})

// ---- routes ----

const startRoutes = async (t, secrets, audit = createAuditLog({ dir: path.join(dataDir, `audit-routes-${counter++}`) })) => {
  const app = express()
  app.use(express.json())
  app.use('/api/secrets', createSecretsRoutes({ secrets, audit }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const call = async (method, route, { body, owner = true } = {}) => {
    const headers = { 'content-type': 'application/json' }
    if (owner) headers.authorization = `Bearer ${getKey()}`
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/secrets${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text) }
  }
  return { call, audit }
}

test('secrets routes need the owner', async (t) => {
  const { call } = await startRoutes(t, freshService())
  assert.equal((await call('GET', '', { owner: false })).status, 401)
  assert.equal((await call('PUT', '/X', { owner: false, body: { value: 'whatever value' } })).status, 401)
  assert.equal((await call('DELETE', '/X', { owner: false })).status, 401)
})

test('PUT stores a value; no response ever contains it', async (t) => {
  const secrets = freshService()
  const { call, audit } = await startRoutes(t, secrets)
  const value = 'route plaintext value 0007'

  const put = await call('PUT', '/SERVICE_KEY', { body: { value, description: 'service' } })
  assert.equal(put.status, 200)
  assert.equal(put.body.success, true)
  assert.equal(put.body.secret.name, 'SERVICE_KEY')
  assert.ok(!put.text.includes(value))

  const list = await call('GET', '')
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.secrets.map(s => s.name), ['SERVICE_KEY'])
  assert.equal(list.body.secrets[0].description, 'service')
  assert.ok(!list.text.includes(value))
  assert.ok(!list.text.includes('ciphertext'))

  const replaced = await call('PUT', '/SERVICE_KEY', { body: { value: 'replacement value 0008' } })
  assert.equal(replaced.status, 200)
  assert.ok(!replaced.text.includes('replacement value'))
  assert.equal(await secrets.get('SERVICE_KEY'), 'replacement value 0008')

  const del = await call('DELETE', '/SERVICE_KEY')
  assert.equal(del.status, 200)
  assert.equal((await call('DELETE', '/SERVICE_KEY')).status, 404)

  const { events } = await audit.list({})
  assert.deepEqual(events.map(e => [e.action, e.target]), [
    ['secret.delete', 'SERVICE_KEY'], ['secret.set', 'SERVICE_KEY'], ['secret.set', 'SERVICE_KEY']
  ])
  assert.equal(events[2].actor.type, 'owner-key')
  assert.ok(!JSON.stringify(events).includes('value 000'))
})

test('the owner can manage a plugin secret by its full name', async (t) => {
  const secrets = freshService()
  const { call } = await startRoutes(t, secrets)
  const put = await call('PUT', `/${encodeURIComponent('void-plugin-alpha/API_KEY')}`, { body: { value: 'owner set for plugin 09' } })
  assert.equal(put.status, 200)
  assert.equal(await createPluginSecrets(secrets, 'void-plugin-alpha').get('API_KEY'), 'owner set for plugin 09')
  assert.equal((await call('DELETE', `/${encodeURIComponent('void-plugin-alpha/API_KEY')}`)).status, 200)
})

test('PUT rejects bad names, values and descriptions', async (t) => {
  const { call } = await startRoutes(t, freshService())
  assert.equal((await call('PUT', '/bad%20name', { body: { value: 'valid value 1234' } })).status, 400)
  assert.equal((await call('PUT', `/${encodeURIComponent('../etc')}`, { body: { value: 'valid value 1234' } })).status, 400)
  assert.equal((await call('PUT', `/${encodeURIComponent('other/x')}`, { body: { value: 'valid value 1234' } })).status, 400)
  assert.equal((await call('PUT', '/GOOD', { body: {} })).status, 400)
  assert.equal((await call('PUT', '/GOOD', { body: { value: '' } })).status, 400)
  assert.equal((await call('PUT', '/GOOD', { body: { value: 12345678 } })).status, 400)
  assert.equal((await call('PUT', '/GOOD', { body: { value: 'valid value 1234', description: 5 } })).status, 400)
})
