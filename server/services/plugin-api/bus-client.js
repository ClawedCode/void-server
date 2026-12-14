/**
 * The worker-thread side of the plugin bus. A plugin that runs code in a worker thread passes the port from
 * ctx.services.bus.port() to the thread (transferList) along with ctx.services.bus.clientPath, and in the thread:
 *
 *   const { createBusClient } = require(workerData.busClient)
 *   const bus = createBusClient(workerData.busPort)
 *   const card = await bus.request('cards.render', { template: 'quote', fields: { quote: 'hi' } })
 *   await bus.handle('status', async (input, { from }) => ({ ok: true }))
 *   await bus.on('livecode.session-opened', (payload, { from }) => { ... })
 *   await bus.emit('done', { id })
 *
 * The same API as ctx.services.bus; every check runs on the server's side of the port, bound to the plugin the
 * port was made for. This file has no dependencies so it loads in any thread. close() ends the port, which
 * removes the handlers and listeners registered through it.
 */
function createBusClient (port) {
  let next = 0
  const waiting = new Map()
  const handlers = new Map()
  const listeners = new Map()

  const toError = (wire) => Object.assign(new Error(wire?.message || 'bus request failed'), { status: wire?.status || 500, code: wire?.code || 'error' })

  const ask = (msg) => new Promise((resolve, reject) => {
    const id = ++next
    waiting.set(id, { resolve, reject })
    port.postMessage({ ...msg, id })
  })

  port.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return
    if (msg.t === 'reply' && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id)
      waiting.delete(msg.id)
      return msg.ok ? resolve(msg.value) : reject(toError(msg.error))
    }
    if (msg.t === 'call') {
      const handler = handlers.get(msg.method)
      return Promise.resolve()
        .then(() => (handler ? handler(msg.input, { from: msg.from }) : Promise.reject(Object.assign(new Error('no handler'), { status: 503 }))))
        .then(
          (value) => port.postMessage({ t: 'result', id: msg.id, ok: true, value }),
          (err) => port.postMessage({ t: 'result', id: msg.id, ok: false, error: { status: err?.status, code: err?.code, message: String(err?.message || 'failed') } })
        )
    }
    if (msg.t === 'event') {
      const listener = listeners.get(msg.ref)
      if (listener) Promise.resolve().then(() => listener(msg.payload, { from: msg.from })).catch(() => {})
    }
  })

  return {
    request: (ref, input, { timeoutMs } = {}) => ask({ t: 'request', ref, input, timeoutMs }),
    emit: (event, payload) => ask({ t: 'emit', event, payload }),
    handle: (method, handler) => {
      handlers.set(method, handler)
      return ask({ t: 'handle', method })
    },
    on: (ref, listener) => {
      listeners.set(ref, listener)
      return ask({ t: 'on', ref })
    },
    close: () => port.close()
  }
}

module.exports = { createBusClient }
