// A worker thread on the plugin bus (tests/unit/plugin-bus.test.js): it takes over echo.measure (answering
// length + offset, 100 by default, so the test can tell threads apart), emits echo.said, and reports what an
// undeclared request does. Sent "handle-again", it registers its handler once more and reports the outcome.
const { parentPort, workerData } = require('worker_threads')
const { createBusClient } = require(workerData.busClient)

const bus = createBusClient(workerData.busPort)
const offset = workerData.offset ?? 100
const measure = ({ text }) => ({ length: text.length + offset })

async function main () {
  await bus.handle('measure', measure)
  const emitted = await bus.emit('said', { text: 'from the thread' })
  const undeclared = await bus.request('caller.anything', {}).then(() => 'answered', (err) => err.code)
  parentPort.postMessage({ ready: true, emitted, undeclared })
}

parentPort.on('message', (command) => {
  if (command !== 'handle-again') return
  bus.handle('measure', measure).then(() => 'ok', (err) => err.code).then((again) => parentPort.postMessage({ again }))
})

main().catch((err) => parentPort.postMessage({ error: err.message }))
