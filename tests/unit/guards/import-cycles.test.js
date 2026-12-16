// Guard: no new require() cycles in server code. A cycle hands one module a half-built exports
// object at load time; the known ones below are broken by requiring lazily inside functions.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
const KNOWN = new Set([
  'server/services/ai/config-store.js -> server/services/ai/materialize.js -> server/services/ai/runtimes/ollama.js',
  'server/services/federation/audio-sync-service.js -> server/services/federation/federation-service.js -> server/services/federation/relay-client-service.js',
  'server/services/federation/federation-service.js -> server/services/federation/relay-client-service.js -> server/services/federation/memory-sync-service.js',
  // Both sides lazy: getRecordService() wires ipfs-service in, and ipfs-service's unpin guard asks the record service
  'server/services/federation/records/record-service.js -> server/services/ipfs-service.js',
  // Lazy on two sides: memory-service requires record-format inside editedSinceRecord, and memory-inbox requires
  // memory-service inside getMemoryInbox(); record-format needs only memory-inbox's LIMITS at load time
  'server/services/federation/records/record-format.js -> server/services/memory-inbox.js -> server/services/memory-service.js',
  // Both sides lazy, inside the shared instances: the mirror applies what it stores through the importer, and the
  // importer asks the mirror whether an author is blocked
  'server/services/federation/records/record-import.js -> server/services/federation/records/record-mirror.js',
  // Both sides lazy, as with the record service: getStatementPins() wires ipfs-service and the remote pins in, and
  // ipfs-service's unpin and re-upload guards ask the statement pins; record-remote-pin needs ipfs-service only in
  // nodeReachability and getRemotePins()
  'server/services/ipfs-service.js -> server/services/plugin-manager/statements/statement-pins.js',
  'server/services/federation/records/record-remote-pin.js -> server/services/ipfs-service.js -> server/services/plugin-manager/statements/statement-pins.js'
])

const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : jsFiles(full)
  return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') ? [full] : []
})

const resolveLocal = (from, spec) => {
  const base = path.resolve(path.dirname(from), spec)
  return [base, `${base}.js`, path.join(base, 'index.js')].find(c => fs.existsSync(c) && fs.statSync(c).isFile())
}

const findCycles = () => {
  const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/')
  const graph = new Map(jsFiles(path.join(ROOT, 'server')).map((file) => {
    const deps = [...fs.readFileSync(file, 'utf8').matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)]
      .map(m => resolveLocal(file, m[1])).filter(Boolean).map(rel)
    return [rel(file), deps]
  }))
  const cycles = new Set()
  const stack = []
  const onStack = new Set()
  const done = new Set()
  const visit = (node) => {
    stack.push(node)
    onStack.add(node)
    for (const dep of graph.get(node) ?? []) {
      if (onStack.has(dep)) {
        const cycle = stack.slice(stack.indexOf(dep))
        const start = cycle.indexOf([...cycle].sort()[0])
        cycles.add([...cycle.slice(start), ...cycle.slice(0, start)].join(' -> '))
      } else if (!done.has(dep)) visit(dep)
    }
    stack.pop()
    onStack.delete(node)
    done.add(node)
  }
  for (const node of graph.keys()) if (!done.has(node)) visit(node)
  return [...cycles].sort()
}

test('server code has no new require cycles', () => {
  assert.deepEqual(findCycles().filter(c => !KNOWN.has(c)), [])
})

test('the known-cycle list has no stale entries', () => {
  const current = new Set(findCycles())
  assert.deepEqual([...KNOWN].filter(c => !current.has(c)), [])
})
