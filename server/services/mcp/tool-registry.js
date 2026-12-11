// MCP tools contributed by plugins with the `tools` capability. Each plugin registers through
// ctx.services.tools (forPlugin), and its tools are named "<plugin-short-name>_<tool>". The loader clears a
// plugin's tools before (re)loading it, when its init fails and when it is disabled or uninstalled.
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
    const { name, description, inputSchema, handler, write } = def
    if (typeof name !== 'string' || !TOOL_NAME.test(name)) {
      throw new Error('Tool name must be 1-64 letters, digits, "_" or "-"')
    }
    if (typeof description !== 'string' || !description.trim() || description.length > MAX_DESCRIPTION) {
      throw new Error(`Tool description must be a non-empty string (at most ${MAX_DESCRIPTION} characters)`)
    }
    if (typeof handler !== 'function') throw new Error('Tool handler must be a function')
    const fullName = `${shortName(pluginName)}_${name}`
    if (fullName.length > MAX_FULL_NAME) throw new Error(`Tool name ${fullName} is longer than ${MAX_FULL_NAME} characters`)
    if (tools.has(fullName)) throw new Error(`Tool ${fullName} is already registered`)
    tools.set(fullName, {
      name: fullName,
      description: description.trim(),
      inputSchema: checkSchema(inputSchema),
      write: write === true,
      plugin: pluginName,
      handler
    })
    return fullName
  }

  const unregisterPlugin = (pluginName) => {
    for (const [fullName, tool] of tools) if (tool.plugin === pluginName) tools.delete(fullName)
  }

  // The capability object handed to one plugin as ctx.services.tools
  const forPlugin = (pluginName) => {
    if (RESERVED.has(shortName(pluginName))) {
      throw new Error(`Plugin short name "${shortName(pluginName)}" is reserved for core MCP tools`)
    }
    return { register: (def) => register(pluginName, def) }
  }

  return {
    forPlugin,
    unregisterPlugin,
    clear: () => tools.clear(),
    list: () => [...tools.values()]
  }
}

module.exports = { createToolRegistry, defaultRegistry: createToolRegistry() }
