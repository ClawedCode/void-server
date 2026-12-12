# API Explorer

**Settings › API** lists every HTTP route the running server answers, core and plugin, read from its live Express router. Nothing in it is written by hand, so it cannot drift from the code: a route added, removed or put behind another gate shows up as soon as the server restarts.

## What each route shows

| Field | Where it comes from |
|-------|---------------------|
| `method`, `path` | The router stack (`server/lib/route-walker.js`). Params keep their Express form (`:id`, `:n(\d+)`); a route declared with a regular expression is shown as that pattern |
| `source` | `core`, or the loaded plugin whose mount path (`/api/<mount>` or `/<mount>`) holds the route |
| `auth` | The gates the route passes, see below |
| `bodyLimit` | The app-wide JSON parser's cap for the path (`server/middleware/body-parser.js`): express's `100kb`, a core exception, or the plugin's manifest `bodyLimit`. `route` means the route reads its body itself (raw uploads) |
| `summary` | The route file's header comment, or none |

`auth` is one of:

| Value | Meaning |
|-------|---------|
| `owner` | The owner key, `ADMIN_TOKEN` or a device session token (`Authorization: Bearer ...`). Every `/api/*` and `/wallet/api/*` route not on the owner gate's public list |
| `public` | No credential: owner sign-in, `GET /api/version`, `/health`, the federation manifest, identity and ping |
| `mcp-key` | The MCP key (`data/mcp/.key`), see [MCP.md](MCP.md) |
| `federation` | The federation router's own auth: a peer or admin token when `FEDERATION_AUTH_MODE` is set, open when it is off; the owner always passes |
| `federation-peer` | As `federation`, and the caller must hold the peer role (or be admin or local) |
| `federation-admin` | The owner or a local caller, in every mode; also the federation admin token once `FEDERATION_AUTH_MODE` is set |

The values come from the gates themselves: the owner gate's public list and MCP endpoint (`server/middleware/owner-gate.js`), `requireOwner`, and `requireFederationAuth` / `requireFederationRole` (`server/middleware/federation-auth.js`), which carry their allowed paths and role for the explorer to read. A check made inside a handler (the owner key fetch is loopback-only, for instance) is not visible to it.

The page filters by source, method and access, searches path and summary, and has a curl example per route. The examples name credentials only as shell variables, never the real key:

```bash
export VOID_OWNER_KEY="$(cat data/.owner-key)"
curl -s "http://localhost:4401/api/jobs" -H "Authorization: Bearer $VOID_OWNER_KEY"
```

## Endpoints

Both are owner-only.

| Route | Returns |
|-------|---------|
| `GET /api/system/routes` | `{ success, routes: [{ method, path, source, auth, bodyLimit, summary }] }`, sorted by path, then method |
| `GET /api/system/openapi.json` | An OpenAPI 3.1 document of the same graph |

The OpenAPI document has every route as a path (`:id` becomes `{id}`, with a string path parameter; an optional param gives the path with and without it), its summary, the source as its tag, its security (`ownerKey`, `mcpKey` or `federationToken`, all HTTP bearer schemes; an empty list for public routes), and two extensions: `x-auth` (the value above) and `x-body-limit` (for methods other than GET and HEAD). It describes no request or response bodies: the code declares none, and the document invents none. Routes declared with a regular expression or `.all()` cannot be written as OpenAPI paths and appear only in `/api/system/routes`. The **OpenAPI** button on the page downloads the document.

## Route summaries

A route file in `server/routes/` documents its routes in the comment it opens with, one line per route:

```js
// Notification center API (owner only).
//   GET    /api/notifications             { items, total, counts, limit, offset, hasMore }
//   POST   /api/notifications/:id/read     mark one read
```

The text after the path is the summary, as written. `GET /a, DELETE /a  text` documents two routes; a header that says `mounted at /api/x` gives paths relative to that prefix. Only the opening comment counts: comments further down the file are not read. Routes without a header line are listed plainly.

`tests/unit/route-docs-honesty.test.js` boots the server and fails when a header names a route that does not exist (a typo, a removed or moved route), so fix the comment along with the route. Routes with no header line are reported as a warning count per prefix.

## Limits

The walker reads Express 4's router internals (`app._router.stack` and each layer's `route`, `regexp` and `keys`); that is isolated in `server/lib/route-walker.js` and needs revisiting on an Express upgrade. A sub-app mounted with `app.use(path, express())` is opaque to it and is not listed; void-server and its plugins mount routers.
