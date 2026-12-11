const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { safeListener } = require('../../server/lib/safe-listener')

const quiet = (t) => {
  const lines = []
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  return lines
}

// Fails the test if any unhandled rejection escapes while fn runs.
const noUnhandled = async (t, fn) => {
  let escaped = null
  const onRejection = (reason) => { escaped = reason }
  process.on('unhandledRejection', onRejection)
  t.after(() => process.off('unhandledRejection', onRejection))
  await fn()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(escaped, null)
}

test('a rejecting async listener is logged, not left unhandled', async (t) => {
  const lines = quiet(t)
  const emitter = new EventEmitter()
  emitter.on('go', safeListener('Test listener', async () => { throw new Error('boom') }))
  await noUnhandled(t, async () => {
    emitter.emit('go')
    await new Promise(resolve => setImmediate(resolve))
  })
  assert.ok(lines.some(line => line.includes('Test listener') && line.includes('boom')), lines.join('\n'))
})

test('a synchronous throw is caught the same way', async (t) => {
  const lines = quiet(t)
  const emitter = new EventEmitter()
  emitter.on('go', safeListener('Sync listener', () => { throw new Error('sync boom') }))
  await noUnhandled(t, async () => { emitter.emit('go') })
  assert.ok(lines.some(line => line.includes('sync boom')))
})

test('arguments reach the listener and onError gets the error and the arguments', async (t) => {
  quiet(t)
  const seen = []
  const listener = safeListener('Args', async (a, b) => { seen.push([a, b]); throw new Error('nope') }, {
    onError: (err, a, b) => seen.push([err.message, a, b])
  })
  await noUnhandled(t, async () => {
    listener(1, 2)
    await new Promise(resolve => setImmediate(resolve))
  })
  assert.deepEqual(seen, [[1, 2], ['nope', 1, 2]])
})

test('a failing onError is logged too', async (t) => {
  const lines = quiet(t)
  const listener = safeListener('Twice', async () => { throw new Error('first') }, {
    onError: async () => { throw new Error('second') }
  })
  await noUnhandled(t, async () => {
    listener()
    await new Promise(resolve => setImmediate(resolve))
  })
  assert.ok(lines.some(line => line.includes('second')), lines.join('\n'))
})

test('a listener that succeeds logs nothing', async (t) => {
  const lines = quiet(t)
  let ran = false
  safeListener('Fine', async () => { ran = true })()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ran, true)
  assert.deepEqual(lines, [])
})
