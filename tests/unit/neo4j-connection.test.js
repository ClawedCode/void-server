// Neo4j driver lifecycle: one driver per service, shared connection attempts, a retry interval
// while Neo4j is down, and honest availability after a query hits a dead connection.
const test = require('node:test')
const assert = require('node:assert/strict')

const { Neo4jService } = require('../../server/services/neo4j-service')

const unavailable = () => Object.assign(new Error('Failed to connect to server'), { code: 'ServiceUnavailable' })

// A stand-in for the neo4j-driver module: `up` decides whether Neo4j answers. Counts drivers made and closed.
const fakeDriverModule = () => {
  const mod = {
    up: false,
    created: 0,
    closed: 0,
    verifies: 0,
    queryError: null,
    auth: { basic: (user, password) => ({ user, password }) },
    driver: () => {
      mod.created++
      let open = true
      return {
        verifyConnectivity: async () => {
          mod.verifies++
          await new Promise(resolve => setImmediate(resolve))
          if (!open) throw new Error('driver closed')
          if (!mod.up) throw unavailable()
        },
        close: async () => {
          if (open) mod.closed++
          open = false
        },
        session: () => ({
          close: async () => {},
          run: async () => {
            if (mod.queryError) throw mod.queryError
            return { records: [{ toObject: () => ({ ok: 1 }) }] }
          }
        })
      }
    }
  }
  return mod
}

const make = (options = {}) => {
  const mod = fakeDriverModule()
  const service = new Neo4jService({ uri: 'bolt://fake:7687', driverModule: mod, ...options })
  return { mod, service }
}

const alive = mod => mod.created - mod.closed

test('concurrent callers share one connection attempt and one driver', async () => {
  const { mod, service } = make()
  mod.up = true
  const results = await Promise.all([service.isAvailable(), service.isAvailable(), service.connect(), service.tryConnect()])
  assert.deepEqual(results, [true, true, true, { connected: true }])
  assert.equal(mod.created, 1)
  assert.equal(mod.verifies, 1)
  assert.equal(service.connected, true)
  await service.close()
  assert.equal(alive(mod), 0)
})

test('while Neo4j is down, isAvailable does not open a driver on every call', async () => {
  const { mod, service } = make({ retryIntervalMs: 60000 })
  for (let i = 0; i < 20; i++) assert.equal(await service.isAvailable(), false)
  assert.equal(mod.created, 1, 'one attempt within the retry interval')
  assert.equal(alive(mod), 0, 'the failed driver is closed')
  assert.equal(service.getStatus().errorCode, 'NOT_RUNNING')
  await assert.rejects(service.connect(), { code: 'ServiceUnavailable' })
  await assert.rejects(service.read('RETURN 1'), { code: 'ServiceUnavailable' })
  assert.equal(mod.created, 1)
})

test('tryConnect ignores the retry interval but never leaks a driver', async () => {
  const { mod, service } = make({ retryIntervalMs: 60000 })
  assert.equal(await service.isAvailable(), false)
  assert.deepEqual(await service.tryConnect(), { connected: false, error: 'Neo4j is not running' })
  assert.equal(mod.created, 2)
  assert.equal(alive(mod), 0)
  mod.up = true
  assert.deepEqual(await service.tryConnect(), { connected: true })
  assert.equal(alive(mod), 1)
  assert.equal(service.getStatus().error, null)
  await service.close()
})

test('down -> up -> down -> up: a lost connection flips to unavailable and recovers on its own', async () => {
  const { mod, service } = make({ retryIntervalMs: 0 })

  assert.equal(await service.isAvailable(), false)
  assert.equal(alive(mod), 0)

  mod.up = true
  assert.equal(await service.isAvailable(), true)
  assert.deepEqual(await service.read('RETURN 1'), [{ ok: 1 }])
  assert.equal(alive(mod), 1)

  // Neo4j dies: the next query fails with a connection error and the service stops claiming availability
  mod.up = false
  mod.queryError = unavailable()
  await assert.rejects(service.write('CREATE (n)'), { code: 'ServiceUnavailable' })
  assert.equal(service.connected, false)
  assert.equal(service.getStatus().errorCode, 'NOT_RUNNING')
  assert.equal(await service.isAvailable(), false)
  assert.equal(alive(mod), 0, 'the dead driver is closed')

  // Neo4j returns: the next check reconnects with a single new driver
  mod.up = true
  mod.queryError = null
  assert.equal(await service.isAvailable(), true)
  assert.deepEqual(await service.read('RETURN 1'), [{ ok: 1 }])
  assert.equal(alive(mod), 1)
  assert.equal(mod.created, 3, 'one driver per connection attempt that outlived an outage')
  await service.close()
  assert.equal(alive(mod), 0)
})

test('a query error that is not a connection error keeps the service available', async () => {
  const { mod, service } = make()
  mod.up = true
  assert.equal(await service.isAvailable(), true)
  mod.queryError = Object.assign(new Error('Invalid input'), { code: 'Neo.ClientError.Statement.SyntaxError' })
  await assert.rejects(service.read('NOT CYPHER'), /Invalid input/)
  assert.equal(service.connected, true)
  assert.equal(mod.created, 1)
  await service.close()
})

test('getFullStatus notices a Neo4j that died after connecting', async () => {
  const { mod, service } = make({ retryIntervalMs: 60000 })
  mod.up = true
  assert.equal((await service.getFullStatus()).connected, true)
  mod.up = false
  const status = await service.getFullStatus()
  assert.equal(status.connected, false)
  assert.equal(status.errorCode, 'NOT_RUNNING')
  assert.equal(alive(mod), 0)
  mod.up = true
  assert.equal((await service.getFullStatus()).connected, true)
  assert.equal(alive(mod), 1)
  await service.close()
})

test('disconnect clears the retry interval so new settings are tried at once', async () => {
  const { mod, service } = make({ retryIntervalMs: 60000 })
  assert.equal(await service.isAvailable(), false)
  mod.up = true
  assert.equal(await service.isAvailable(), false, 'still inside the retry interval')
  await service.disconnect()
  assert.equal(await service.isAvailable(), true)
  assert.equal(alive(mod), 1)
  await service.close()
})

test('close waits for an attempt in flight and leaves no driver open', async () => {
  const { mod, service } = make()
  mod.up = true
  const pending = service.isAvailable()
  await service.close()
  await pending
  assert.equal(service.driver, null)
  assert.equal(service.connected, false)
  assert.equal(alive(mod), 0)
})
