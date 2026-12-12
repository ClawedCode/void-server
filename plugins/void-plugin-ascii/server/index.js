// ASCII plugin: server entry. Registers the pure text tools (banner, box, decorate, chart) through the tools
// capability, for MCP clients (ascii_*) and for inline {{@ascii.<tool> ...}} calls in other plugins' text.
const { TOOLS } = require('./tools')

module.exports = function asciiPlugin (app, ctx) {
  const { tools } = ctx.services
  if (!tools) throw new Error('void-plugin-ascii needs the tools capability')
  const names = TOOLS.map(tool => tools.register(tool))
  ctx.log.info(`🔤 ASCII text tools registered: ${names.join(', ')}`)
}
