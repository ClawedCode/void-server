// ctx.services.notify: only with the "notify" capability; source forced to plugin:<name>, dedupKey
// namespaced per plugin, and a per-plugin rate limit.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')
const { createPluginNotify, RATE_LIMIT } = require('../../server/services/plugin-notify')
const { createNotificationStore } = require('../../server/services/notifications')

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
const makeStore = () => createNotificationStore({ file: path.join(tmpDir('plugin-notify-'), 'n.json'), emit: () => {}, log: () => {} })

const contextFor = (manifest, notifications, pluginName = 'void-plugin-demo') => buildPluginContext({
  manifest,
  pluginName,
  mountPath: '/demo',
  app: express(),
  core: { dataRoot: tmpDir('plugin-notify-data-'), express, notifications }
})

test('notify is a known capability, kept in step with the doctor', () => {
  assert.ok(CAPABILITIES.includes('notify'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('notify'))
})

test('ctx.services.notify exists only when the manifest declares the capability', () => {
  const store = makeStore()
  assert.equal(contextFor({}, store).services.notify, undefined)
  assert.equal(contextFor({ capabilities: ['broadcast'] }, store).services.notify, undefined)
  assert.equal(typeof contextFor({ capabilities: ['notify'] }, store).services.notify, 'function')
})

test('the source is forced to plugin:<name> and the dedupKey is namespaced per plugin', async () => {
  const store = makeStore()
  const demo = contextFor({ capabilities: ['notify'] }, store).services.notify
  const other = contextFor({ capabilities: ['notify'] }, store, 'void-plugin-other').services.notify

  const item = await demo({ title: 'Digest ready', body: '3 new items', priority: 'low', dedupKey: 'digest', link: '/demo', source: 'core:backup' })
  assert.equal(item.source, 'plugin:void-plugin-demo')
  assert.equal(item.dedupKey, 'void-plugin-demo:digest')
  assert.equal(item.link, '/demo')

  const again = await demo({ title: 'Digest ready', dedupKey: 'digest' })
  assert.equal(again.id, item.id)
  assert.equal(again.count, 2)
  const theirs = await other({ title: 'Digest ready', dedupKey: 'digest' })
  assert.notEqual(theirs.id, item.id, 'another plugin with the same key gets its own item')

  // A core key cannot be reached from a plugin
  await store.notify({ title: 'Snapshot failed', source: 'core:backup', dedupKey: 'snapshot-failed' })
  const spoof = await demo({ title: 'x', dedupKey: 'snapshot-failed' })
  assert.equal(spoof.count, 1)
  assert.equal((await store.list()).total, 4)
})

test('invalid input is refused with 400 (bad link, missing title)', async () => {
  const notify = contextFor({ capabilities: ['notify'] }, makeStore()).services.notify
  await assert.rejects(notify({ title: 'x', link: 'https://evil.example' }), err => err.status === 400)
  await assert.rejects(notify({ title: 'x', link: '//evil.example' }), err => err.status === 400)
  await assert.rejects(notify({ body: 'no title' }), err => err.status === 400)
  await assert.rejects(notify({ title: 'x', dedupKey: 'a'.repeat(201) }), err => err.status === 400)
  await assert.rejects(notify(), err => err.status === 400)
})

test(`each plugin may send ${RATE_LIMIT.max} per minute; extra calls are dropped (null) and logged once`, async () => {
  const store = makeStore()
  let t = 0
  const lines = []
  const windows = new Map()
  const options = { now: () => t, log: (line) => lines.push(line), windows }
  const demo = createPluginNotify(store, 'void-plugin-demo', options)
  const other = createPluginNotify(store, 'void-plugin-other', options)

  for (let i = 0; i < RATE_LIMIT.max; i++) assert.ok(await demo({ title: `n${i}` }))
  assert.equal(await demo({ title: 'one too many' }), null)
  assert.equal(await demo({ title: 'two too many' }), null)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /void-plugin-demo/)
  assert.ok(await other({ title: 'other plugin is unaffected' }))

  t += RATE_LIMIT.windowMs
  assert.ok(await demo({ title: 'next minute' }))
  assert.equal((await store.list({ limit: 200 })).total, RATE_LIMIT.max + 2)

  // A plugin reloaded within the window keeps its budget (the windows are per plugin name).
  const reloaded = createPluginNotify(store, 'void-plugin-demo', options)
  for (let i = 1; i < RATE_LIMIT.max; i++) await reloaded({ title: `r${i}` })
  assert.equal(await reloaded({ title: 'over' }), null)
})

// 'critical' is for the core (failed backups, incidents); a plugin's most urgent notice is 'high'.
test('a plugin notification asking for critical priority is stored as high', async () => {
  const store = makeStore()
  const notify = createPluginNotify(store, 'void-plugin-demo', { windows: new Map() })
  assert.equal((await notify({ title: 'Alarm', priority: 'critical' })).priority, 'high')
  assert.equal((await notify({ title: 'Info', priority: 'low' })).priority, 'low')
})
