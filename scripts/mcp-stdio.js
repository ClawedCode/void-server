#!/usr/bin/env node
// MCP server over stdio, for MCP clients that launch a local command (see docs/MCP.md):
//   node scripts/mcp-stdio.js
// Reads newline-delimited JSON-RPC messages on stdin and writes replies to stdout, one per line. The memory
// tools run in this process against the same Neo4j and data directory (VOID_DATA_DIR) as the server; plugin
// tools live in the running server and are only offered over HTTP.
//
// No key is needed: the client spawns this process as the local user, who can read data/ anyway. It still
// obeys data/mcp/config.json: it refuses to start while MCP is disabled, refuses requests if MCP is
// disabled while it runs, and offers memory.add only with the write grant. Tool calls are audited.
const path = require('path')

// stdout carries protocol messages only: everything the services log goes to stderr.
for (const method of ['log', 'info', 'warn']) console[method] = console.error

require('dotenv').config({ path: path.join(__dirname, '..', '.env') })
const { scrubConsole, registerEnvSecrets } = require('../server/lib/scrub')
registerEnvSecrets()
scrubConsole(console)

const readline = require('readline')
const store = require('../server/services/mcp/store')
const audit = require('../server/services/audit-log')
const { createMcpServer, fail } = require('../server/services/mcp/server')
const { createMemoryTools } = require('../server/services/mcp/memory-tools')
const { version } = require('../package.json')

const DISABLED = 'MCP is disabled; enable it in void-server Settings › General › MCP'

// JSON.parse throws on bad input; a bad line is answered with a parse error, not a crash.
const parseLine = (line) => {
  try {
    return { message: JSON.parse(line) }
  } catch {
    return { error: fail(null, -32700, 'Parse error: each line must be one JSON-RPC message') }
  }
}

const createLineHandler = (mcp) => async (line) => {
  if (!line.trim()) return null
  const { message, error } = parseLine(line)
  if (error) return error
  if (!store.readConfigSync().enabled) {
    return message && typeof message === 'object' && message.id !== undefined && message.method ? fail(message.id, -32000, DISABLED) : null
  }
  return mcp.handle(message).catch((err) => {
    console.error(`❌ MCP stdio: ${err.message}`)
    return fail(message?.id, -32603, 'Internal error')
  })
}

const main = () => {
  if (!store.readConfigSync().enabled) {
    console.error(`❌ ${DISABLED}`)
    process.exit(1)
  }
  const memoryTools = createMemoryTools()
  const mcp = createMcpServer({
    tools: () => memoryTools,
    allowWrite: () => store.readConfigSync().allowWrite,
    audit,
    transport: 'stdio',
    version
  })
  const handleLine = createLineHandler(mcp)
  const pending = new Set()
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  input.on('line', (line) => {
    const work = handleLine(line).then((reply) => {
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`)
    })
    pending.add(work)
    work.finally(() => pending.delete(work))
  })
  // The client closed stdin: finish what is in flight, then exit (the Neo4j driver would keep us alive).
  input.on('close', () => {
    Promise.allSettled([...pending]).then(() => process.exit(0))
  })
}

main()
