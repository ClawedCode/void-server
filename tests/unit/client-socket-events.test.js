// client/src/lib/socketEvents.js: what useSocketEvent does with the socket (one listener for one
// or several events, removed again by the returned function).
const test = require('node:test')
const assert = require('node:assert/strict')

const fakeSocket = () => {
  const handlers = new Map()
  return {
    on: (event, fn) => handlers.set(event, [...(handlers.get(event) || []), fn]),
    off: (event, fn) => handlers.set(event, (handlers.get(event) || []).filter(h => h !== fn)),
    fire: (event, payload) => (handlers.get(event) || []).forEach(fn => fn(payload)),
    count: () => [...handlers.values()].reduce((n, list) => n + list.length, 0)
  }
}

test('subscribe adds one listener per event and the returned function removes them all', async () => {
  const { subscribe, eventKey } = await import('../../client/src/lib/socketEvents.js')
  const socket = fakeSocket()
  const seen = []
  const off = subscribe(socket, ['a', 'b', 'a'], payload => seen.push(payload))
  assert.equal(socket.count(), 2, 'duplicates collapse')
  socket.fire('a', 1)
  socket.fire('b', 2)
  socket.fire('c', 3)
  assert.deepEqual(seen, [1, 2])
  off()
  assert.equal(socket.count(), 0)
  assert.equal(eventKey('x'), eventKey(['x']), 'a string and a one-item list are the same subscription')
  assert.equal(subscribe(null, 'x', () => {})(), undefined, 'no socket yet: nothing to remove')
})
