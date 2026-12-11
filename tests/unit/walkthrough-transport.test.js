const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/walkthrough/transport.js')

const ORIGIN = 'http://localhost:4491'
const tick = () => new Promise(resolve => setImmediate(resolve))

const harness = async (opts = {}) => {
  const { createTransport } = await load()
  const listeners = new Set()
  const win = {
    location: { origin: ORIGIN },
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn)
  }
  const posted = []
  const frameWin = (n) => ({ n, postMessage: (msg, origin) => posted.push({ n, msg, origin }) })
  const wins = { 1: frameWin(1), 2: frameWin(2) }
  const transport = createTransport({
    win, frameCount: 2, getFrame: (n) => ({ contentWindow: wins[n] }),
    sendTimeoutMs: 40, readyTimeoutMs: 40, queryTimeoutMs: 40, ...opts
  })
  const deliver = (source, data, origin = ORIGIN) => listeners.forEach(fn => fn({ source, origin, data }))
  return { transport, wins, posted, deliver, listeners }
}

test('send posts with explicit origin and unique id, resolves on matching response', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:ready', actions: [] })
  const p1 = h.transport.send(1, { type: 'walkthrough:command', action: 'a.b', args: {} })
  const p2 = h.transport.send(1, { type: 'walkthrough:command', action: 'a.c', args: {} })
  await tick()
  assert.equal(h.posted.length, 2)
  assert.ok(h.posted.every(p => p.origin === ORIGIN))
  assert.notEqual(h.posted[0].msg.id, h.posted[1].msg.id)
  h.deliver(h.wins[1], { type: 'walkthrough:response', id: h.posted[1].msg.id, ok: true, result: 2 })
  h.deliver(h.wins[1], { type: 'walkthrough:response', id: h.posted[0].msg.id, ok: true, result: 1 })
  assert.equal((await p1).result, 1)
  assert.equal((await p2).result, 2)
})

test('ignores messages from wrong origin or unknown source', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:ready' }, 'http://evil.example')
  h.deliver({}, { type: 'walkthrough:ready' })
  const res = await h.transport.send(1, { type: 'walkthrough:command', action: 'a.b' })
  assert.equal(res.ok, false)
  assert.match(res.error, /did not become ready/)
})

test('send times out into a failed result when the frame never answers', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:ready' })
  const res = await h.transport.send(1, { type: 'walkthrough:command', action: 'a.b' })
  assert.equal(res.ok, false)
  assert.match(res.error, /did not respond to a\.b/)
})

test('a response from another frame cannot answer the request', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:ready' })
  const p = h.transport.send(1, { type: 'walkthrough:command', action: 'a.b' })
  await tick()
  h.deliver(h.wins[2], { type: 'walkthrough:response', id: h.posted[0].msg.id, ok: true })
  assert.equal((await p).ok, false)
})

test('events emitted during an action are buffered for a later waitForEvent', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:ready' })
  const p = h.transport.send(1, { type: 'walkthrough:command', action: 'a.b' })
  await tick()
  h.deliver(h.wins[1], { type: 'walkthrough:event', name: 'done', data: {} })
  h.deliver(h.wins[1], { type: 'walkthrough:response', id: h.posted[0].msg.id, ok: true })
  await p
  assert.equal(await h.transport.waitForEvent(1, 'done', 40), true)
  assert.equal(await h.transport.waitForEvent(1, 'done', 40), false)
})

test('waitForEvent resolves when the event arrives later, and times out otherwise', async () => {
  const h = await harness()
  const waiting = h.transport.waitForEvent(2, 'x', 500)
  h.deliver(h.wins[2], { type: 'walkthrough:event', name: 'x' })
  assert.equal(await waiting, true)
  assert.equal(await h.transport.waitForEvent(2, 'never', 20), false)
})

test('getState returns state, or null when unanswered', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:ready' })
  const p = h.transport.getState(1)
  await tick()
  h.deliver(h.wins[1], { type: 'walkthrough:state', id: h.posted[0].msg.id, state: { a: 1 } })
  assert.deepEqual(await p, { a: 1 })
  assert.equal(await h.transport.getState(1), null)
})

test('close detaches the listener and settles pending requests', async () => {
  const h = await harness({ sendTimeoutMs: 5000 })
  h.deliver(h.wins[1], { type: 'walkthrough:ready' })
  const p = h.transport.send(1, { type: 'walkthrough:command', action: 'a.b' })
  await tick()
  h.transport.close()
  assert.equal((await p).ok, false)
  assert.equal(h.listeners.size, 0)
})

test('clearEvents drops buffered events so a DOM step only sees ones it caused', async () => {
  const h = await harness()
  h.deliver(h.wins[1], { type: 'walkthrough:event', name: 'saved' })
  h.deliver(h.wins[2], { type: 'walkthrough:event', name: 'saved' })
  h.transport.clearEvents(1)
  assert.equal(await h.transport.waitForEvent(1, 'saved', 20), false)
  assert.equal(await h.transport.waitForEvent(2, 'saved', 20), true)
  h.transport.clearEvents(9)
})
