// Starting federation at boot (server/index.js calls start() after listen()): it brings up the shared
// service and the peer health checks once, logs one line, and never rejects, so a failure cannot
// stop the boot. The relay is never connected: the service's pending relay start is cancelled
// before it fires, and Neo4j is stubbed out.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
const DATA = tmpDir('federation-startup-')
process.env.VOID_DATA_DIR = DATA

const federationModule = require('../../server/services/federation/federation-service')
const peerModule = require('../../server/services/federation/peer-service')
const { getScheduler } = require('../../server/services/scheduler')
require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

const peerService = peerModule.getPeerService()
peerService.isNeo4jAvailable = async () => false

test.after(() => {
  federationModule.stop()
  peerModule.stop()
})

const logged = (t) => {
  const lines = []
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  return lines
}

test('FEDERATION_AUTOSTART=false keeps federation from starting at boot', (t) => {
  const saved = process.env.FEDERATION_AUTOSTART
  t.after(() => { if (saved === undefined) delete process.env.FEDERATION_AUTOSTART; else process.env.FEDERATION_AUTOSTART = saved })
  delete process.env.FEDERATION_AUTOSTART
  assert.equal(federationModule.autostartEnabled(), true)
  process.env.FEDERATION_AUTOSTART = 'false'
  assert.equal(federationModule.autostartEnabled(), false)
})

test('a failed start is logged, resolves, and is tried again on the next call', async (t) => {
  const lines = logged(t)
  const identity = path.join(DATA, 'federation', 'identity.json')
  fs.mkdirSync(path.dirname(identity), { recursive: true })
  fs.writeFileSync(identity, '{not json')

  await federationModule.start()
  assert.equal(lines.filter(line => line.startsWith('❌ Federation failed to start')).length, 1)
  assert.equal(getScheduler().get('peer-health'), null)

  fs.rmSync(identity)
  await federationModule.start()
  federationModule.stop() // before the relay start fires
  assert.equal(lines.filter(line => line.startsWith('🌐 Federation started')).length, 1)
})

test('start runs once: the shared service and one set of health checks, also when Neo4j is unreachable', async (t) => {
  const lines = logged(t)
  const first = federationModule.start()
  assert.equal(federationModule.start(), first)
  await first
  federationModule.stop()

  const service = federationModule.getFederationService()
  assert.equal(peerService.federationService, service)
  assert.ok(getScheduler().get('peer-health'))
  // The federation routes start the peer service too: the same start, nothing new
  assert.equal(peerService.start(service), peerService.start(service))
  assert.equal(lines.filter(line => line.startsWith('🌐 Federation started')).length, 0)
})

test('a Neo4j that fails while the peer copy is prepared leaves the health checks running', async (t) => {
  logged(t)
  const fresh = new peerModule.PeerService()
  fresh.isNeo4jAvailable = async () => true
  fresh.cleanupDuplicateServerIds = async () => { throw new Error('Neo4j went away') }
  t.after(() => fresh.stopHealthChecks())
  const federation = { peersLoaded: false }

  await fresh.start(federation)
  assert.ok(fresh.healthCheckJob)
  assert.equal(fresh.federationService, federation)
})
