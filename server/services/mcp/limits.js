// Size limits for everything the MCP server returns or accepts, and the error type tools throw for bad input.
const LIMITS = Object.freeze({
  MAX_ITEMS: 25,              // memories per response
  DEFAULT_ITEMS: 10,
  MAX_CONTENT_CHARS: 1000,    // memory text per item
  MAX_CONTEXT_CHARS: 200,
  MAX_TAGS: 10,
  MAX_TAG_CHARS: 50,
  MAX_RESPONSE_BYTES: 32 * 1024, // serialized tool result, whole response
  MAX_QUERY_CHARS: 500,       // memory.search query, memory.get/related id
  MAX_RECALL_CHARS: 4000,     // memory.recall context
  MAX_ADD_CHARS: 4000         // memory.add content
})

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)

// An error whose message is meant for the calling agent (bad arguments, missing memory, refused write).
class ToolError extends Error {}

module.exports = { LIMITS, clip, ToolError }
