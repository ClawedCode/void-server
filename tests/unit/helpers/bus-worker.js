// A worker thread on the plugin bus (tests/unit/plugin-bus.test.js): it takes over echo.measure (answering
// length + 100 so the test can tell it apart), emits echo.said, and reports what an undeclared request does.
const { parentPort, workerData } = require('worker_threads')
const { createBusClient } = require(workerData.busClient)

const bus = createBusClient(workerData.busPort)

async function main () {
  await bus.handle('measure', ({ text }) => ({ length: text.length + 100 }))
  const emitted = await bus.emit('said', { text: 'from the thread' })
  const undeclared = await bus.request('caller.anything', {}).then(() => 'answered', (err) => err.code)
  parentPort.postMessage({ ready: true, emitted, undeclared })
}

main().catch((err) => parentPort.postMessage({ error: err.message }))
