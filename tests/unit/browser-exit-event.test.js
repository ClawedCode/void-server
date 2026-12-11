// server/services/browser-service.js: a launched browser window closing is pushed to the owner's
// sockets (browser:status), so the Browsers page refreshes without polling the status route.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { setIO } = require('../../server/utils/broadcast')
const { announceBrowserExit, DATA_DIR } = require('../../server/services/browser-service')

test('a browser closing is announced to the owner room with whether its profile holds a session', async (t) => {
  const emitted = []
  setIO({ to: room => ({ emit: (event, payload) => emitted.push([room, event, payload]) }) })
  t.after(() => setIO(null))

  await announceBrowserExit('fresh')
  fs.mkdirSync(path.join(DATA_DIR, 'signed-in'), { recursive: true })
  fs.writeFileSync(path.join(DATA_DIR, 'signed-in', 'Local State'), '{}')
  t.after(() => fs.rmSync(path.join(DATA_DIR, 'signed-in'), { recursive: true, force: true }))
  await announceBrowserExit('signed-in')

  assert.deepEqual(emitted, [
    ['owner', 'browser:status', { id: 'fresh', running: false, authenticated: false }],
    ['owner', 'browser:status', { id: 'signed-in', running: false, authenticated: true }]
  ])
})
