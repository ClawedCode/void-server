// Model Context Protocol server core: the JSON-RPC 2.0 methods an MCP tool server needs (initialize, ping,
// tools/list, tools/call), independent of transport. scripts/mcp-stdio.js and server/routes/mcp.js feed it
// one parsed message at a time and send back what handle() returns (null: nothing to send).
//
// Write tools (memory.add, plugin tools registered with write: true) are hidden from tools/list and refused
// unless allowWrite() is true. Every tools/call on a known tool is audited with the tool name, outcome and
// result count; arguments (query text) are never recorded.
const { LIMITS, clip, ToolError } = require('./limits')
const { scrub } = require('../../lib/scrub')

// Newest first: an unknown requested version is answered with the newest
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS = [
  'Tools for the void-server memory graph.',
  'Use memory.recall with the task or conversation at hand to pull relevant context,',
  'memory.search for specific words, and memory.get or memory.related to follow memory ids.',
  'memory.add (when available) stores a new memory.'
].join(' ')

const ERRORS = {
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const reply = (id, result) => ({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
// HTTP-level refusal (auth, rate limit, bad headers) as a JSON-RPC error body
const sendRpcError = (res, status, message) => res.status(status).json(fail(null, -32000, message))

// Tool output as one text block, cut to the response byte cap.
const toText = (payload) => {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null)
  if (Buffer.byteLength(text) <= LIMITS.MAX_RESPONSE_BYTES) return text
  const marker = '…[truncated]'
  const room = LIMITS.MAX_RESPONSE_BYTES - Buffer.byteLength(marker)
  // Cutting mid-character leaves a replacement character, never invalid UTF-8
  return `${Buffer.from(text).subarray(0, room).toString('utf8').replace(/�$/, '')}${marker}`
}
const resultCount = (payload) => (typeof payload?.count === 'number' ? payload.count : null)
const toolResult = (text, isError) => ({ content: [{ type: 'text', text }], isError })

const createMcpServer = ({ tools, allowWrite, audit, transport, version = null }) => {
  const actor = { type: 'mcp', label: `MCP client (${transport})` }
  const visibleTools = () => tools().filter(t => !t.write || allowWrite())

  const record = (name, status, results) =>
    audit.record({ auditActor: actor }, 'mcp.tool.call', name, { transport, status, results })

  const callTool = async (id, params) => {
    const { name, arguments: args = {} } = params
    if (typeof name !== 'string' || !isPlainObject(args)) {
      return fail(id, ERRORS.INVALID_PARAMS, 'tools/call needs a tool name and an arguments object')
    }
    const tool = tools().find(t => t.name === name)
    if (!tool) return fail(id, ERRORS.INVALID_PARAMS, `Unknown tool: ${clip(name, 80)}`)
    if (tool.write && !allowWrite()) {
      await record(name, 'refused', 0)
      return reply(id, toolResult(`${name} needs MCP write access, which the owner has not granted (Settings › General › MCP).`, true))
    }
    const outcome = await Promise.resolve().then(() => tool.handler(args)).then(
      payload => ({ payload }),
      error => ({ error })
    )
    if (outcome.error) {
      const { error } = outcome
      const message = error instanceof ToolError
        ? error.message
        : `Tool failed: ${clip(scrub(String(error?.message ?? error)), 300)}`
      if (!(error instanceof ToolError)) console.log(`⚠️ MCP tool ${name} failed: ${scrub(String(error?.message ?? error))}`)
      await record(name, 'error', 0)
      return reply(id, toolResult(message, true))
    }
    await record(name, 'ok', resultCount(outcome.payload))
    return reply(id, toolResult(toText(outcome.payload), false))
  }

  const methods = {
    initialize: (id, params) => reply(id, {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(params.protocolVersion)
        ? params.protocolVersion
        : SUPPORTED_PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'void-server', title: 'void-server memory', ...(version && { version }) },
      instructions: INSTRUCTIONS
    }),
    ping: (id) => reply(id, {}),
    'tools/list': (id) => reply(id, {
      tools: visibleTools().map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
    }),
    'tools/call': callTool
  }

  // One parsed JSON-RPC message in; the response object, or null for notifications and client responses.
  const handle = async (message) => {
    if (!isPlainObject(message) || message.jsonrpc !== '2.0') {
      return fail(message?.id, ERRORS.INVALID_REQUEST, 'Expected one JSON-RPC 2.0 message')
    }
    const { id, method, params = {} } = message
    if (method === undefined && ('result' in message || 'error' in message)) return null
    if (typeof method !== 'string' || !isPlainObject(params)) {
      return fail(id, ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC request')
    }
    if (id === undefined) return null // notifications (initialized, cancelled) need no action
    if (!Object.hasOwn(methods, method)) return fail(id, ERRORS.METHOD_NOT_FOUND, `Method not found: ${clip(method, 80)}`)
    return methods[method](id, params)
  }

  return { handle }
}

module.exports = { createMcpServer, fail, sendRpcError, SUPPORTED_PROTOCOL_VERSIONS }
