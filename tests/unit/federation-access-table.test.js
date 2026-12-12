// The route access table in docs/FEDERATION.md (Access Control) is the one scripts/federation-access-table.js
// makes from the federation router: a route that is added, removed or given another gate fails here until
// the table is made again. Loads the router only; nothing is contacted.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const { accessTable, DOC_PATH, START, END } = require('../../scripts/federation-access-table')

test('docs/FEDERATION.md lists every federation route with the gates it passes', (t) => {
  t.mock.method(console, 'log', () => {})
  const doc = fs.readFileSync(DOC_PATH, 'utf8')
  const start = doc.indexOf(START)
  const end = doc.indexOf(END)
  assert.ok(start >= 0 && end > start, 'the access table markers are missing from docs/FEDERATION.md')

  const documented = doc.slice(start + START.length, end).trim()
  assert.equal(documented, accessTable(), 'out of date: run node scripts/federation-access-table.js --write')
})

test('the table names the gate of each kind of route', (t) => {
  t.mock.method(console, 'log', () => {})
  const rows = new Map(accessTable().split('\n').slice(2).map(line => {
    const [method, route, access] = line.slice(2, -2).split(' | ')
    return [`${method} ${route.replace(/`/g, '')}`, access]
  }))
  assert.equal(rows.get('GET /manifest'), 'Anyone, in every auth mode')
  assert.equal(rows.get('POST /verify-peer'), 'Admin')
  assert.match(rows.get('POST /memories/export'), /^Admin, or a peer at `verified` or `trusted` with a request proof$/)
  assert.match(rows.get('POST /gated/memories/import'), /^Admin, then a wallet proof at ACOLYTE/)
  assert.match(rows.get('POST /gated/audio/export'), /^A wallet proof at DISCIPLE/)
  assert.match(rows.get('POST /dht/find-node'), /^Anyone; DHT mode only/)
  assert.match(rows.get('POST /dht/announce'), /^Admin, or a peer's signed announcement/)
})
