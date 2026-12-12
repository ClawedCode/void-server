// MCP tools contributed by plugins with the `tools` capability. Each plugin registers through
// ctx.services.tools (forPlugin), and its tools are named "<plugin-short-name>_<tool>". The loader clears a
// plugin's tools before (re)loading it, when its init fails and when it is disabled or uninstalled.
// A tool registered with pure: true is a deterministic text tool without side effects: it may also be called
// inline from owner text as {{@<short>.<tool> ...}} (server/lib/inline-tools.js, ctx.services.tools.expandInline).
const { expandInlineTools } = require('../../lib/inline-tools')
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const PLUGIN_PREFIX = 'void-plugin-'
// Core tool namespaces a plugin's short name may not take
const RESERVED = new Set(['memory'])
const MAX_DESCRIPTION = 1000
// Clients pass tool names to model APIs that accept only [A-Za-z0-9_-]{1,64}
const MAX_FULL_NAME = 64
const MAX_SCHEMA_BYTES = 8 * 1024

const shortName = (pluginName) => pluginName.replace(PLUGIN_PREFIX, '')

// A copy of the schema, which must be a small JSON object schema.
const checkSchema = (schema) => {
  if (schema === undefined) return { type: 'object', properties: {} }
  const text = schema && typeof schema === 'object' && schema.type === 'object' ? JSON.stringify(schema) : null
  if (!text || Buffer.byteLength(text) > MAX_SCHEMA_BYTES) {
    throw new Error(`inputSchema must be a JSON schema with type "object" (at most ${MAX_SCHEMA_BYTES} bytes)`)
  }
  return JSON.parse(text)
}

const createToolRegistry = () => {
  const tools = new Map() // full name -> tool

  const register = (pluginName, def = {}) => {
    const { name, description, inputSchema, handler, write, pure } = def
    if (typeof name !== 'string' || !TOOL_NAME.test(name)) {
      throw new Error('Tool name must be 1-64 letters, digits, "_" or "-"')
    }
    if (typeof description !== 'string' || !description.trim() || description.length > MAX_DESCRIPTION) {
      throw new Error(`Tool description must be a non-empty string (at most ${MAX_DESCRIPTION} characters)`)
    }
    if (typeof handler !== 'function') throw new Error('Tool handler must be a function')
    if (pure === true && write === true) throw new Error('A pure text tool cannot be a write tool')
    const fullName = `${shortName(pluginName)}_${name}`
    if (fullName.length > MAX_FULL_NAME) throw new Error(`Tool name ${fullName} is longer than ${MAX_FULL_NAME} characters`)
    if (tools.has(fullName)) throw new Error(`Tool ${fullName} is already registered`)
    tools.set(fullName, {
      name: fullName,
      description: description.trim(),
      inputSchema: checkSchema(inputSchema),
      write: write === true,
      pure: pure === true,
      plugin: pluginName,
      handler
    })
    return fullName
  }

  // The pure tool called inline as "<short>.<tool>", or null (the short name must be the tool's own plugin)
  const inlineTool = (dotted) => {
    const [short, name] = dotted.split('.')
    const tool = tools.get(`${short}_${name}`)
    return tool?.pure && shortName(tool.plugin) === short ? tool : null
  }
  const inlineTools = () => [...tools.values()].filter(t => t.pure).map(t => {
    const short = shortName(t.plugin)
    return { name: `${short}.${t.name.slice(short.length + 1)}`, description: t.description }
  })
  const expandInline = (text, options = {}) => expandInlineTools(text, { maxCalls: options.maxCalls, lookup: inlineTool })

  const unregisterPlugin = (pluginName) => {
    for (const [fullName, tool] of tools) if (tool.plugin === pluginName) tools.delete(fullName)
  }

  // The capability object handed to one plugin as ctx.services.tools
  const forPlugin = (pluginName) => {
    if (RESERVED.has(shortName(pluginName))) {
      throw new Error(`Plugin short name "${shortName(pluginName)}" is reserved for core MCP tools`)
    }
    return { register: (def) => register(pluginName, def), expandInline, inlineTools }
  }

  return {
    forPlugin,
    unregisterPlugin,
    inlineTools,
    expandInline,
    clear: () => tools.clear(),
    list: () => [...tools.values()]
  }
}

module.exports = { createToolRegistry, defaultRegistry: createToolRegistry() }
