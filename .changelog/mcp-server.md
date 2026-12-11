---
section: Added
---
- **MCP server for the memory graph** - Coding agents such as Claude Code and other MCP clients can use `memory.search`, `memory.get`, `memory.related`, `memory.recall` (the same retrieval chat uses for context) and, with a separate write grant, `memory.add`. Connect over stdio (`node scripts/mcp-stdio.js`) or Streamable HTTP at `/api/mcp`, which is loopback-only and needs its own rotatable bearer key. Off by default: enable it, grant writes, rotate the key and copy client snippets in Settings › General › MCP. Results are capped (25 items, trimmed text, 32 KiB per response), carry ids and provenance but never embeddings, and every tool call is audited without its query text. Plugins can add tools with the new `tools` capability. See docs/MCP.md
