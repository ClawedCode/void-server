// The calendar plugin's routes on a throwaway server for tests: its own data dir, the owner's key, a clock the test
// sets, the chat context provider and the audit trail it records.
const fs = require('fs')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { createChatContextRegistry } = require('../../../server/services/plugin-api/plugin-chat-context')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { createEventStore } = require('../server/store')
const { createRouter } = require('../server/routes')
const { registerCalendarContext } = require('../server/context')

const ADMIN = 'calendar-routes-test-token'
const manifest = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))

/** Start the routes with the owner's zone `zone` and the clock at `clock`; stop() closes the server */
async function startCalendar ({ zone, clock }) {
  const savedAdmin = process.env.ADMIN_TOKEN
  process.env.ADMIN_TOKEN = ADMIN
  const state = { clock, audits: [] }
  const dataRoot = tmpDir('calendar-routes-')
  const chatContext = createChatContextRegistry()
  const ctx = buildPluginContext({
    manifest: manifest(),
    pluginName: 'void-plugin-calendar',
    mountPath: '/calendar',
    inTree: true,
    core: { dataRoot, express, appVersion: '0.19.0', chatContext, audit: { record: (req, action, target, detail) => state.audits.push({ action, target, detail }) } }
  })
  // The plugin's own wiring, with the test clock
  const store = createEventStore({ file: ctx.lib.resolveInside(ctx.dataDir, 'events.json'), lib: ctx.lib })
  await store.update((data) => { data.settings.timeZone = zone })
  registerCalendarContext({ chatContext: ctx.services.chatContext, store, now: () => state.clock })
  const app = express()
  app.use(express.json({ limit: '3mb' }))
  app.use(ctx.apiPath, createRouter({ express, store, lib: ctx.lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, now: () => state.clock }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()

  const call = async (method, route, body, { auth = true, raw = false } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/calendar${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${ADMIN}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, headers: res.headers, body: raw ? await res.text() : await res.json() }
  }
  const provider = () => chatContext.providers().find(p => p.plugin === 'void-plugin-calendar')
  return {
    state,
    dataRoot,
    call,
    ask: (message) => provider().provide({ message, chat: { id: 'c' }, maxTokens: 200 }),
    ledger: () => JSON.parse(fs.readFileSync(path.join(dataRoot, 'void-plugin-calendar', 'events.json'), 'utf8')),
    stop: async () => {
      if (savedAdmin === undefined) delete process.env.ADMIN_TOKEN
      else process.env.ADMIN_TOKEN = savedAdmin
      await new Promise(resolve => server.close(resolve))
    }
  }
}

module.exports = { startCalendar, manifest, createChatContextRegistry, buildPluginContext }
