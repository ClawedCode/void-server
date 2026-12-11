// MCP over Streamable HTTP, plus the owner's MCP settings.
//   POST   /api/mcp                 one JSON-RPC message -> JSON response (202 for notifications). MCP key.
//   GET    /api/mcp, DELETE /api/mcp  405: no server-sent event stream, no sessions.
//   GET    /api/mcp/config          { enabled, allowWrite, hasKey, http, stdio }            (owner)
//   PUT    /api/mcp/config          { enabled?, allowWrite? } -> same, plus key on first enable (owner)
//   POST   /api/mcp/key/rotate      -> { key }, the only other time a key is shown          (owner)
// The owner gate already sends /api/mcp through middleware/mcp-auth.js (rate limit, loopback, key); the
// endpoint checks access again so the router is safe on its own.
const path = require('path')
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { requireMcpAccess } = require('../middleware/mcp-auth')
const { asyncRoute } = require('../lib/http-error')
const { errorHandler } = require('../middleware/error-handler')
const { DATA_DIR } = require('../utils/data-dir')
const defaultStore = require('../services/mcp/store')
const defaultAudit = require('../services/audit-log')
const { createMcpServer, sendRpcError: rpcError, SUPPORTED_PROTOCOL_VERSIONS } = require('../services/mcp/server')
const { createMemoryTools, defaultMemory } = require('../services/mcp/memory-tools')
const { defaultRegistry } = require('../services/mcp/tool-registry')

const STDIO_SCRIPT = path.resolve(__dirname, '../../scripts/mcp-stdio.js')

const createMcpRoutes = ({
  store = defaultStore,
  memory = defaultMemory,
  toolRegistry = defaultRegistry,
  audit = defaultAudit,
  version = null,
  port = 4401
} = {}) => {
  const router = express.Router()
  const memoryTools = createMemoryTools({ memory })
  const mcp = createMcpServer({
    tools: () => [...memoryTools, ...toolRegistry.list()],
    allowWrite: () => store.readConfigSync().allowWrite,
    audit,
    transport: 'http',
    version
  })
  const access = requireMcpAccess(store)

  router.post('/', access, asyncRoute(async (req, res) => {
    const requested = req.headers['mcp-protocol-version']
    if (requested !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
      return rpcError(res, 400, `Unsupported MCP-Protocol-Version: ${String(requested).slice(0, 40)}`)
    }
    const response = await mcp.handle(req.body)
    if (!response) return res.status(202).end()
    res.json(response)
  }))

  const notAllowed = (req, res) => {
    res.set('Allow', 'POST')
    rpcError(res, 405, 'This MCP server answers POST requests only (no event stream, no sessions)')
  }
  router.get('/', access, notAllowed)
  router.delete('/', access, notAllowed)

  // ---- owner settings ----

  const view = () => ({
    ...store.readConfigSync(),
    hasKey: store.hasKey(),
    http: { url: `http://127.0.0.1:${port}/api/mcp` },
    stdio: { command: 'node', args: [STDIO_SCRIPT], env: { VOID_DATA_DIR: DATA_DIR } }
  })

  router.get('/config', requireOwner, (req, res) => res.json({ success: true, ...view() }))

  router.put('/config', requireOwner, asyncRoute(async (req, res) => {
    const patch = {}
    for (const field of ['enabled', 'allowWrite']) {
      if (typeof req.body?.[field] === 'boolean') patch[field] = req.body[field]
    }
    const { key } = await store.updateConfig(patch)
    await audit.record(req, 'config.mcp', null, patch)
    console.log(`✏️ MCP settings: ${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(' ') || 'unchanged'}`)
    res.json({ success: true, ...view(), ...(key && { key }) })
  }))

  router.post('/key/rotate', requireOwner, asyncRoute(async (req, res) => {
    const key = store.rotateKey()
    await audit.record(req, 'mcp.key.rotate')
    console.log('🔑 MCP key rotated')
    res.json({ success: true, key })
  }))

  router.use(errorHandler)
  return router
}

module.exports = { createMcpRoutes }
