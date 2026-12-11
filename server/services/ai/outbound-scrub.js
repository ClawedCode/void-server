// Single choke point for text sent to AI providers: ai-provider wraps every provider it builds, so
// chat, prompt templates, plugin AI and connection tests all pass through here. Only registered exact
// secrets and key shapes are removed (scrubForModel); ordinary user text is never changed.
const { scrubForModel } = require('../../lib/scrub')

const scrubMessage = (m) => (m && typeof m.content === 'string' ? { ...m, content: scrubForModel(m.content) } : m)

const scrubOptions = (options = {}) => ({
  ...options,
  ...(typeof options.systemPrompt === 'string' && { systemPrompt: scrubForModel(options.systemPrompt) }),
  ...(Array.isArray(options.messages) && { messages: options.messages.map(scrubMessage) })
})

// Returns the provider with generate() scrubbing its prompt and options first.
const guardOutbound = (provider) => {
  if (!provider) return provider
  const generate = provider.generate.bind(provider)
  provider.generate = (prompt, options) => generate(scrubForModel(prompt), scrubOptions(options))
  return provider
}

module.exports = { guardOutbound, scrubOptions }
