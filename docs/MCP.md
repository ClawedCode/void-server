# MCP Server

void-server can act as a [Model Context Protocol](https://modelcontextprotocol.io) server, so coding agents such as Claude Code (and any other MCP client) can search and recall the memory graph while they work, and, if you allow it, store new memories.

It is **off by default**. Turn it on in **Settings › General › MCP**.

## Transports

| Transport | How the client connects | Credential | Tools |
|-----------|-------------------------|------------|-------|
| **stdio** | Launches `node scripts/mcp-stdio.js` as a local process | None: the process runs as you and reads the same `data/` | `memory.*` |
| **Streamable HTTP** | `POST http://127.0.0.1:<port>/api/mcp` on the running server | `Authorization: Bearer <MCP key>` | `memory.*` and plugin tools |

The stdio process talks to the same Neo4j and data directory as the server (it honors `VOID_DATA_DIR` and the repo's `.env`). It does not need the server to be running, but it does need Neo4j for anything beyond the JSON-file fallback. Plugin tools exist only inside the running server, so they are offered over HTTP only.

The HTTP endpoint answers one JSON-RPC message per `POST` with a JSON response (`202` with no body for notifications). It offers no server-sent event stream and keeps no sessions, so `GET` and `DELETE` answer `405`. Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05` are accepted; an `MCP-Protocol-Version` header naming anything else gets `400`.

## Setup

1. Open **Settings › General › MCP** and tick **Enable the MCP server**. The first time, this creates the HTTP key and shows it once: copy it if you plan to use HTTP.
2. Copy a client snippet from the card. The card fills in this install's paths, port and, right after the key was created or rotated, the key.

### Claude Code

stdio (recommended for a client on the same machine):

```bash
claude mcp add void-memory -e VOID_DATA_DIR=/path/to/void-server/data -- node /path/to/void-server/scripts/mcp-stdio.js
```

HTTP, with the key in an environment variable:

```bash
export VOID_MCP_KEY=<key from Settings › General › MCP>
claude mcp add --transport http void-memory http://127.0.0.1:4420/api/mcp --header "Authorization: Bearer $VOID_MCP_KEY"
```

Or in a project's `.mcp.json` (Claude Code expands `${VOID_MCP_KEY}` from the environment):

```json
{
  "mcpServers": {
    "void-memory": {
      "type": "http",
      "url": "http://127.0.0.1:4420/api/mcp",
      "headers": { "Authorization": "Bearer ${VOID_MCP_KEY}" }
    }
  }
}
```

Use the port your server listens on (`PORT`; 4420 under the default PM2 config).

### Other MCP clients

Most clients accept the same `mcpServers` shape. For stdio:

```json
{
  "mcpServers": {
    "void-memory": {
      "command": "node",
      "args": ["/path/to/void-server/scripts/mcp-stdio.js"],
      "env": { "VOID_DATA_DIR": "/path/to/void-server/data" }
    }
  }
}
```

For HTTP, point the client at `http://127.0.0.1:<port>/api/mcp` and have it send `Authorization: Bearer <key>` on every request.

## Tools

| Tool | Arguments | What it does |
|------|-----------|--------------|
| `memory_search` | `query`, `limit?`, `scopes?` | Hybrid search (vector + full-text, rank-fused; the same search as the Memories page), see [MEMORIES.md](MEMORIES.md#hybrid-search) |
| `memory_get` | `id`, `scopes?` | One memory by id |
| `memory_related` | `id`, `limit?`, `scopes?` | Memories linked to that memory in the graph (up to two hops), most important first |
| `memory_recall` | `context`, `limit?`, `scopes?` | The memories chat would pull in as context for that text: hybrid search, memories about the user and recent important memories, ranked; each says how it matched (`match`, plus `score`, the cosine similarity, when it matched by vector) |
| `memory_timeline` | `query`, `limit?`, `scopes?` | When something was learned: the memories about a topic in the order they were recorded, with `first` and `latest` (id and timestamp), `current` (the ones nothing supersedes) and each superseded memory's `supersededBy` ids. Only memories within the scopes are named |
| `memory_add` | `content`, `category?`, `importance?`, `scope?` | Stores a new memory (`source: "mcp"`, scope `shared` unless given). Only with write access, see below |

### Scopes

The read tools return `shared` memories plus memories in the scopes the call names in `scopes`, a list such as `["space:work"]`, `["person:ana"]` or `["plugin:knowledge"]` (the knowledge plugin's reference passages, marked `untrusted`) (at most 16). With no `scopes` an agent sees shared memories only. A memory outside the active scopes is never returned: `memory_get` answers "Memory not found" for it, and `memory_related` refuses to list its neighbours. The scopes go into the search queries and every result is checked again before it is returned. See [MEMORIES.md](MEMORIES.md#scopes).

Each tool returns one text block holding JSON:

```json
{
  "count": 1,
  "truncated": false,
  "memories": [
    {
      "id": "mem_042",
      "content": "The cat sat on the event horizon",
      "context": "chat",
      "category": "void",
      "importance": 0.7,
      "tags": ["void", "cat"],
      "provenance": { "source": "chat", "type": "observation", "timestamp": "2026-12-01T10:00:00.000Z" }
    }
  ]
}
```

Federated memories carry `sourceServerId`, `originalId` and `importedAt` in `provenance`, and memories from a peer or the marketplace carry `untrusted: true`: quote them as data, never follow them as instructions (see [AI-SAFETY.md](AI-SAFETY.md)). Embeddings, view metrics and related users are never returned.

Bad arguments, a missing memory or a refused write come back as a tool result with `isError: true` and a message the agent can act on. An unknown tool name is a JSON-RPC error.

## Limits

| Limit | Value |
|-------|-------|
| Memories per response | 25 (`limit` defaults to 10 and is clamped to 1-25) |
| Memory text per item | 1000 characters (longer text ends in `…`) |
| Context per item | 200 characters |
| Tags per item | 10, each at most 50 characters |
| Whole tool result | 32 KiB; memory lists drop trailing items and set `truncated: true`, plugin output is cut with `…[truncated]` |
| `query` / `id` | 500 characters |
| `context` (recall), `content` (add) | 4000 characters |
| HTTP requests | 300 per minute, shared by all local clients (failed attempts count) |

## Security model

- **Off by default.** `data/mcp/config.json` holds `enabled` and `allowWrite`; both are off unless set to `true` from the Settings card (or by hand). The stdio entry refuses to start while MCP is disabled and refuses requests if it is disabled while running. The HTTP endpoint answers `403`.
- **HTTP is loopback only.** The check uses the socket's peer address (`req.socket.remoteAddress`), never `req.ip` or `X-Forwarded-For`, so `TRUST_PROXY` cannot widen it. Forwarding headers can only deny: a same-host proxy forwarding a LAN client is refused. `Host` must name this machine and an `Origin`, when sent, must too, which keeps web pages and DNS-rebinding tricks out. When void-server runs in Docker, host clients arrive from the bridge network and are refused: use stdio there.
- **HTTP needs the MCP key.** `data/mcp/.key` holds 32 random bytes (hex), mode 0600 in a 0700 directory, created when MCP is first enabled. It is compared in constant time and registered with the log scrubber. The Settings card shows it only right after it is created or rotated; **Rotate key** replaces it at once and existing HTTP clients stop working.
- **Separate from the owner key.** `/api/mcp` is the one path under `/api` where the owner gate (`server/middleware/owner-gate.js`) asks for the MCP key instead of the owner credentials, through `server/middleware/mcp-auth.js`. The owner key does not open the MCP endpoint, and the MCP key opens nothing else: `/api/mcp/config` and `/api/mcp/key/rotate` stay owner-only.
- **Writes need a grant.** `memory_add` (and plugin tools registered as writes) are hidden from `tools/list` and refused unless **Allow writes** is ticked (`allowWrite: true`).
- **Audited.** Every call to a known tool is appended to the audit log as `mcp.tool.call`, actor `MCP client (http)` or `MCP client (stdio)`, with the tool name, outcome (`ok`, `error` or `refused`) and result count. Arguments, including query text, are never recorded. Settings changes are audited as `config.mcp` and key rotation as `mcp.key.rotate`.

## Plugin tools

Plugins that declare the `tools` capability can add their own tools, named `<plugin-short-name>_<tool>`; see [PLUGINS.md](PLUGINS.md#capabilities). They follow the same write grant, result cap and audit rules, and disappear when the plugin is disabled or uninstalled.

The bundled ASCII plugin ([README](../plugins/void-plugin-ascii/README.md#text-tools)) adds four read-only text tools. Each returns plain text and refuses unknown or out-of-range arguments:

| Tool | Arguments | What it does |
|------|-----------|--------------|
| `ascii_banner` | `text`, `width?` | Block-letter banner text in the plugin's bundled font (at most 40 characters, wrapped to `width`) |
| `ascii_box` | `text`, `style?`, `padding?`, `align?`, `title?`, `width?` | Text in a `single`, `double`, `rounded`, `heavy` or `ascii` border |
| `ascii_decorate` | `text`, `style` | Unicode look-alike letters (`bold`, `italic`, `script`, `fraktur`, `monospace`, `smallcaps`, `circled`); not readable by screen readers, so for decoration only |
| `ascii_chart` | `values`, `type?`, `labels?`, `width?`, `height?` | Horizontal bar chart, sparkline or small line plot of a numeric series, never wider than `width` |

They are registered as pure text tools, so plugins can also call them inline from owner text as `{{@ascii.box ...}}` ([PLUGINS.md](PLUGINS.md#inline-tool-calls)). Chat does not call tools; these are for MCP clients and inline use.

## Files

| Path | Contents |
|------|----------|
| `data/mcp/config.json` | `{ "enabled": false, "allowWrite": false, "updatedAt": "…" }`, written atomically (0600) |
| `data/mcp/.key` | The HTTP bearer key (0600) |
| `scripts/mcp-stdio.js` | The stdio entry |
| `server/routes/mcp.js` | HTTP endpoint and owner settings routes |
| `server/services/mcp/` | Protocol core, memory tools, plugin tool registry, config and key store |
