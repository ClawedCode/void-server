// The calendar plugin's routes on a throwaway server for tests: its own data dir, the owner's key, a clock the test
// sets, the chat context provider and the audit trail it records. Subscriptions fetch through the real web
// capability with loopback addresses and any port allowed, so tests serve their calendars from a local HTTP server;
// their addresses go to a secrets file of the test's own.
const fs = require('fs')
const os = require('os')
const path = require('path')
// Before any server module reads it: the secrets' encryption key lives in the data dir
process.env.VOID_DATA_DIR ||= path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-data-')), 'data')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { createChatContextRegistry } = require('../../../server/services/plugin-api/plugin-chat-context')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { createSafeFetch } = require('../../../server/lib/safe-fetch')
const { createSecretsService } = require('../../../server/services/secrets-service')
const { createScheduler } = require('../../../server/services/scheduler')
const { createEventStore } = require('../server/store')
const { createRouter } = require('../server/routes')
const { registerCalendarContext } = require('../server/context')
const { createSubscriptions, JOB } = require('../server/subscriptions')

const ADMIN = 'calendar-routes-test-token'
const manifest = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))

/** Start the routes with the owner's zone `zone` and the clock at `clock`; stop() closes the server */
async function startCalendar ({ zone, clock }) {
  const savedAdmin = process.env.ADMIN_TOKEN
  process.env.ADMIN_TOKEN = ADMIN
  const state = { clock, audits: [] }
  const dataRoot = tmpDir('calendar-routes-')
  const chatContext = createChatContextRegistry()
  const secrets = createSecretsService({ file: path.join(dataRoot, 'secrets.json') })
  const scheduler = createScheduler({ dir: path.join(dataRoot, 'scheduler'), log: () => {} })
  const { safeFetch } = createSafeFetch({ isAllowedAddress: () => true, defaultPortsOnly: false })
  const ctx = buildPluginContext({
    manifest: manifest(),
    pluginName: 'void-plugin-calendar',
    mountPath: '/calendar',
    inTree: true,
    core: { dataRoot, express, appVersion: '0.19.0', chatContext, secrets, scheduler, safeFetch, audit: { record: (req, action, target, detail) => state.audits.push({ action, target, detail }) } }
  })
  // The plugin's own wiring (index.js), with the test clock and no pause between scheduled refreshes
  const store = createEventStore({ file: ctx.lib.resolveInside(ctx.dataDir, 'events.json'), lib: ctx.lib })
  await store.update((data) => { data.settings.timeZone = zone })
  const logged = []
  const subscriptions = createSubscriptions({
    dir: ctx.lib.resolveInside(ctx.dataDir, 'subscriptions'),
    lib: ctx.lib,
    web: { fetch: (url, options) => ctx.services.web.fetch(url, options) },
    secrets: ctx.services.secrets,
    zone: store.zone,
    audit: ctx.audit,
    log: (line) => logged.push(line),
    now: () => state.clock,
    random: () => 0,
    pause: async () => {}
  })
  const { schedule } = ctx.services
  schedule.register({ ...JOB, run: ({ signal, log }) => subscriptions.runDue({ signal, log }) })
  registerCalendarContext({ chatContext: ctx.services.chatContext, store, subscriptions, now: () => state.clock })
  const app = express()
  app.use(express.json({ limit: '3mb' }))
  app.use(ctx.apiPath, createRouter({ express, store, subscriptions, schedule, lib: ctx.lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, now: () => state.clock }))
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
    subscriptions,
    scheduler,
    logged,
    /** Run the subscriptions job now, as Settings › Jobs › Run now does, and wait for it */
    runJob: async () => {
      await scheduler.start()
      const { done } = await scheduler.runNow(`void-plugin-calendar:${JOB.id}`)
      return done
    },
    call,
    ask: (message) => provider().provide({ message, chat: { id: 'c' }, maxTokens: 200 }),
    ledger: () => JSON.parse(fs.readFileSync(path.join(dataRoot, 'void-plugin-calendar', 'events.json'), 'utf8')),
    stop: async () => {
      if (savedAdmin === undefined) delete process.env.ADMIN_TOKEN
      else process.env.ADMIN_TOKEN = savedAdmin
      await new Promise(resolve => server.close(resolve))
      await scheduler.stop()
    }
  }
}

module.exports = { startCalendar, manifest, createChatContextRegistry, buildPluginContext }
