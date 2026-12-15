# Security

Security practices and controls for void-server.

## Sensitive Data Protection

All sensitive data is stored in the `data/` directory, which is excluded from version control.

Credential files are written owner-only (0600; directories that hold nothing else, 0700). `server/lib/secret-files.js` lists them: on every start the server makes any of them that group or others can read owner-only again (an older release, a hand copy or a restore can leave them 0644) and logs each one it changed, and `npm run doctor` reports them (**Secret files**). File modes are not used on Windows.

| File | Purpose | Protection |
|------|---------|------------|
| `data/.secret-key` | AES-256-GCM master encryption key | gitignored, 0600 permissions |
| `data/wallets/wallets.json` | Wallet seed phrases | gitignored + encrypted, 0600 |
| `data/wallets/settings.json` | Helius and Jupiter API keys, RPC URL | gitignored + keys encrypted, 0600 |
| `data/secrets.json` | Named secrets (core and plugin) | gitignored + encrypted, 0600 |
| `data/audit/` | Operator audit log | gitignored, 0700 / 0600 |
| `data/mcp/.key` | MCP HTTP bearer key | gitignored, 0600 in a 0700 directory |
| `data/logs/client-errors.jsonl` | Browser error reports | gitignored, scrubbed, 0700 / 0600 |
| `data/incidents/incidents.json` | Recurring-failure incidents | gitignored, scrubbed, 0600 |
| `data/policy/` | Output policy rules and violation log (rule ids, hashes and lengths, never text) | gitignored, 0700 / 0600 |
| `data/agent-safety/trust.json` | Agent-safety trust tiers and block fingerprints (hashes, never message text); unused until a feature adopts the helpers | gitignored, 0600 |
| `data/void-plugin-devtools/sessions/` | Agent console sessions: prompts and CLI output (scrubbed), which can quote repository files | gitignored, 0700 / 0600 |
| `data/backups/snapshots/` | Full snapshots of `data/`, including the keys and wallets above | gitignored, 0700 / 0600 |
| `data/models/id_ed25519` | SSH private key for model downloads | gitignored |
| `data/federation-session.json` | Relay hub session token | gitignored, 0600 |
| `data/federation/identity.json` | Federation Ed25519 signing key | gitignored, 0600 |
| `data/ai-providers.json` | API key configuration | gitignored, 0600 |
| `data/neo4j.json` | Neo4j password | gitignored, 0600 |
| `data/ipfs.json` | Pinata JWT | gitignored, 0600 |
| `data/browsers/<id>/` | Browser profiles: cookies and sign-ins | gitignored, 0700 |

## Encryption

Wallet seed phrases are encrypted using:

- **Algorithm**: AES-256-GCM (authenticated encryption)
- **Key Derivation**: PBKDF2 with 100,000 iterations
- **Salt**: Random 64 bytes per encryption
- **IV**: Random 16 bytes per encryption
- **Implementation**: `server/services/wallet/encryption.js`

The master encryption key is generated on first run and stored with restrictive permissions (0600).

## Secret Scrubber

`server/lib/scrub.js` removes secrets from text before it leaves the process. A redaction reads `[redacted:<kind>]`.

| Kind | Shape |
|------|-------|
| `api-key` | `sk-…` style keys (including project and Anthropic-style prefixes) with at least one digit |
| `jwt` | `eyJ….eyJ….<signature>` |
| `private-key` | PEM private key blocks, whole or truncated |
| `github-token` | `ghp_`, `gho_`, `ghs_`, `ghu_`, `ghr_` and `github_pat_` tokens |
| `aws-access-key` | AWS access key ids |
| `bearer` | The token after `Authorization: Bearer` (the header text is kept) |
| `url-password` | The password in `scheme://user:password@host` (user and host are kept) |
| `mnemonic` | 12 or more consecutive lowercase BIP39 words separated by whitespace |
| `secret` | Any value registered with `registerSecret(value)` |

**Registered secrets** are exact values the server knows: the owner key (also after rotation), `ADMIN_TOKEN` and the other credential variables listed in `ENV_SECRET_NAMES`, AI provider API keys when `ai-providers.json` loads, and every value encrypted or decrypted by `server/services/wallet/encryption.js` (wallet seeds, wallet API keys, named secrets). Values shorter than 8 characters are ignored so common strings are never redacted.

Where it runs:

- **Console**: `scrubConsole(console)` is installed first thing in `server/index.js`, so stdout, stderr and the PM2 log files they feed are scrubbed.
- **Logs page**: the Socket.IO log relay (`server/utils/log-relay.js`) and the PM2 log stream (`server/routes/pm2.js`) scrub each line, including lines written before the scrubber existed.
- **Error responses**: the error handler (`server/middleware/error-handler.js`, the one path for route errors) scrubs secrets and the home directory from `{ success: false, error }` messages. Their log lines name the request id (`server/middleware/request-id.js`, also sent back as `X-Request-Id`); a client-supplied `X-Request-Id` is kept only when it matches `[A-Za-z0-9._-]{1,64}`, otherwise a random UUID replaces it, so the header cannot inject text into the logs.
- **AI providers**: `server/services/ai-provider.js` wraps every provider it builds (`server/services/ai/outbound-scrub.js`), so the prompt, system prompt and chat history lose registered secrets and key shapes before any backend sees them. Mnemonic detection is skipped there, because a run of common words can be ordinary user text.
- **Audit log**: entry details pass through `scrubDeep`.
- **Browser error reports and incidents**: every field of a report, and the message and sample stack of every incident, are scrubbed before they are stored (see below).
- **Plugins**: `ctx.lib.scrubSecrets` is `scrub`, and `ctx.lib.secretKinds(text)` lists the kinds `scrub` would redact, for code that must drop text instead of redacting it (the fine-tune plugin's dataset builder).

`scrubDeep(value)` returns a scrubbed copy of a JSON value. Patterns are compiled once (the registered-value pattern is rebuilt only when a new value is registered), and scrubbing 1 MB of log text takes a few milliseconds.

## Audit Log

Owner actions are appended to `data/audit/YYYY-MM.jsonl` (UTC month; directory 0700, files 0600) by `server/services/audit-log.js`. Lines are only ever appended with `fs.appendFile`, one JSON object per line, queued per file so concurrent actions keep their order; nothing rewrites or prunes old lines. A torn last line (a crash mid-append) is skipped when reading.

```json
{"ts":"2026-12-10T20:41:07.512Z","actor":{"type":"session","id":"4f2a…","label":"iPhone · Safari"},"action":"plugin.enable","target":"void-plugin-mud","detail":{}}
```

- **Actor**: `owner-key`, `admin-token`, `session` (with the owner-password device label and session id), `federation-admin` or `local` (federation admin routes), `plugin` (calls a plugin makes through a capability: named secrets, image generation, renders, IPFS pins, audio library tracks), `mcp` (MCP tool calls, labelled with the transport) or `system`. Routes that end the caller's own credential (key rotation, sign-out, password removal) capture the actor when the request arrives.
- **Detail**: a small object passed through `scrubDeep`, with strings clipped to 300 characters and objects kept shallow. Call sites log which fields changed, never values: no seeds, API keys, passwords, secret values or send amounts.
- **Actions**: `incident.dismiss`; `config.ai.preset.save|delete`, `config.ai.assignments`, `config.ai.embeddings.dimensions` (model as target; detail is the size or null for native), `config.ai.recommendation.apply`, `config.backup`, `config.backup.toggle`, `config.wallet.settings`, `config.memories`, `config.ipfs`, `config.plugin`, `config.mcp`; `backup.run`, `backup.restore`, `backup.snapshot.create|restore|delete` (restore details hold the dry-run flag and file counts, never file contents); `plugin.install|uninstall|enable|disable|update`; `federation.peer.add|remove|trust|verify|block|unblock|trust-relationship`; `owner.password.set|change|remove`, `owner.login`, `owner.session.signout|revoke|revoke-all`, `owner.key.rotate`; `wallet.create|delete|send|buy|sign|seed.export`; `secret.set|delete`; `memory.merge`, `memory.source.backfill`, `memory.inbox.approve|dismiss|bulk|settings` (inbox item ids, the new memory id, which fields the owner edited and counts, never memory text); `memory.retrieval.settings` (the settings groups changed: graph, recency, context, citations); `memory.entity.create|update|delete|link|unlink` (entity id as target; detail is the kind, fields changed, memory id and link counts, never names or aliases), `memory.link.supersede|contradict|revoke` (memory id as target; detail is the other memory id and link type, never the note), `memory.review.approve|dismiss` (review id as target; detail is the kind and resolution, never notes or text), `memory.reasoning.settings|analyze|scan` (fields changed, the memory id or the pair count); `mcp.key.rotate`, `mcp.tool.call` (tool name as target; detail is transport, outcome and result count, never the arguments); `system.update` (run id as target; detail is `native` or `docker`); `feature.enable|disable|reset` (feature id as target; detail is the resulting state, the previous state and its source); `policy.rules.update` (no target; detail is the added, removed and changed rule ids and the total and enabled counts, never rule names or patterns); `media.render.create|delete` (render id as target; detail is kind and format, never the code); `audio.render` (track id as target; detail is duration, sample rate, channels and engine, never the code); `audio.library.approve` (track id as target; detail is the server the track came from); `audio.library.samples.fetch` (track id as target; detail is how many missing sample files arrived); `audio.library.create|code` (track id as target; detail is the engine, never the code); `audio.engine.install|uninstall` (engine id as target); `audio.engine.settings` (engine id as target; detail is the mode and whether each program path is set, never the paths); `ipfs.add` (plugin pins; cid as target, detail is the size); `tailscale.serve.enable|disable` (the tailnet machine name as target, or none when refused; detail is success, port and whether anything changed, or the error status).
- **Reading**: `GET /api/audit?month=YYYY-MM&limit=&before=&action=` (owner only) returns `{ events, nextBefore, months }`, newest first. `limit` defaults to 100 (at most 500), `action` is a prefix such as `wallet.`, and `before` is the `nextBefore` cursor from the previous page (each event's `seq` is its line number in the month file). The Logs page shows it under the Audit tab.
- **Writes never fail the action**: `record()` does not reject; a failed append is logged as a warning.

## Browser Error Reports and Incidents

The client reports uncaught errors and unhandled rejections (`client/src/utils/error-reporter.js`) to `POST /api/client-errors`; the server groups recurring failures from jobs, plugins and browsers into incidents (`server/services/incident-service.js`).

- **Gating**: both routes are owner-only through the deny-by-default gate; neither is on the public list. The reporter sends with `fetch` (`keepalive: true`, so a report made while the page unloads still goes out) and sets `Authorization: Bearer <stored credential>` itself, using the browser's own `fetch` captured before the credential interceptor wraps it, so a refused report never raises the sign-in dialog. With no stored credential nothing is sent. `navigator.sendBeacon` is used only when `fetch` is missing or throws; a beacon cannot carry the header, so the gate answers it 401 like any unauthenticated request. Reports from a browser that is not signed in are therefore lost by design: accepting them would mean an unauthenticated write endpoint.
- **Validation**: the body is capped at 16 KB (413), `message` is required, and `message` (1000), `stack` (8000), `source` and `url` (500) and `userAgent` (300) are clipped; `line` and `col` must be non-negative integers and `time` a timestamp (400 otherwise).
- **Redaction**: query strings and fragments are removed from every URL in every field (stack frames keep their `:line:col`), `url` is reduced to the page path, and every field passes through `scrub()`. The client already sends only `location.pathname` and the script URL without its query. Incident messages and sample stacks are scrubbed too, and the data directory, the install directory and the home directory are removed from them.
- **Abuse limits**: 60 reports a minute per client address (429); the client sends at most 10 a minute and each distinct error once per 10 minutes. On the server, repeats of one fingerprint within a minute are counted instead of written, and the log rotates at 1 MiB.
- **Storage**: `data/logs/client-errors.jsonl` (directory 0700, file 0600, appended) and `data/incidents/incidents.json` (0600, written atomically). See [DATA.md](DATA.md).
- **Live updates**: each stored report emits `client-errors:recorded` (`{ fingerprint }` only) and incidents emit `incident:opened` / `incident:resolved`, all through `broadcastToOwner`, so only owner-authenticated sockets receive them. The same holds for the other change announcements views refresh on: `jobs:changed` (`{ id, running }`, scheduler runs) and `browser:status` (`{ id, running, authenticated }`, a launched browser exiting).

## Notifications

The notification center (`server/services/notifications.js`, `data/notifications/notifications.json`) holds short messages for the owner from core services and plugins.

- **Gating**: every `/api/notifications` route is owner-only (deny-by-default gate plus `requireOwner` in the router). Ids must match `^ntf_[0-9a-f]{12}$` (400 otherwise, 404 when unknown) and list filters are validated strictly (a repeated or malformed parameter is a 400).
- **Owner-only socket event**: each change emits `notifications:changed` (unread counts by priority, and the new or updated item) through `broadcastToOwner`, so only sockets that authenticated with the owner credential receive it; guests that connect to unlock get nothing.
- **Content**: `title`, `body`, `dedupKey` and `link` pass through `scrub()` before they are stored or sent; text is stored as plain text (control characters removed, never rendered as HTML) and clipped. A `link` must be an in-app path: one leading `/`, not `//` or `/\` (both would leave the site), no whitespace, backslashes or control characters. The client checks the same rule again before it navigates.
- **Plugins**: only plugins that declare the `notify` capability get `ctx.services.notify`. Their `source` is forced to `plugin:<name>` and their `dedupKey` is stored as `<name>:<key>`, so a plugin cannot pose as the core or fold another plugin's (or the core's) notifications. Each plugin may send 30 a minute (sliding window, kept across plugin reloads); calls past the limit are dropped and resolve to `null` rather than rejecting, so a noisy plugin cannot crash the server with an unawaited rejection.
- **Storage**: 0600, written atomically, at most 500 items (read items are evicted first).

## Plugin Queues

Time-slotted queues (`server/lib/slot-queue.js`, stored by `server/services/slot-queue-store.js` in `data/queues/<owner>/<name>.json`) line up sequenced plugin work.

- **Plugins**: only plugins that declare the `queue` capability get `ctx.services.queue` (`server/services/plugin-api/plugin-queue.js`). The owner of every queue it opens is the plugin itself, so a plugin cannot read, change or delete another plugin's queues. Errors passed to `fail()` go through `scrub()` before they are stored.
- **Paths**: owner and queue names must match `^[A-Za-z0-9_-]{1,80}$` (`assertSafeId`) and the file path is built with `resolveInside`, so no name can leave `data/queues/`. Item ids follow the same rule.
- **Limits**: payloads are JSON of at most 16 KiB, a queue holds at most 1000 items and keeps 50 done items; files are 0600 and written atomically, one read-modify-write at a time per file.
- **Routes** (owner only: deny-by-default gate plus `requireOwner` in the router, under `/api/queues`; always mounted, not an optional feature): `GET /`, `GET /:owner/:name`, `POST /:owner/:name/reorder` (`{ ids }`), `POST /:owner/:name/items/:id/retry`, `DELETE /:owner/:name/items/:id`. Every name and id is checked with `assertSafeId` (400). Bodies use the core 100 kB JSON limit (a full reorder of 1000 ids fits). Reorder, retry and remove are audited as `queue.reorder` (item count), `queue.retry` and `queue.remove` (item id), with `<owner>/<name>` as the target; payloads are never logged or audited.

## Plugin Chat Context and Plugin Bus

Two capabilities let plugins reach past their own routes: `chatContext` adds text to chat prompts, `bus` lets plugins message each other. Both are declared in the manifest (shown as badges on the Plugins page) and listed with their state on **Plugins › Connections**. Design: [ADR 0022](decisions/0022-plugin-chat-context-and-bus.md).

- **Chat context** (`server/services/plugin-api/plugin-chat-context.js`, `server/services/plugin-context.js`): a provider sees the message being answered plus the chat id and space, and nothing else from the chat. Providers of user-installed plugins do not run until the owner turns their plugin on; built-in ones run until turned off; one switch turns all off (`data/config/plugin-context.json`). Each turn: at most 3 providers per plugin, a time limit (1.5 s default, 100 ms-10 s; late results are dropped and the provider's signal aborted), one shared token budget (400 default) with a per-provider cap (at most 1000). Text is cleaned, scrubbed, neutralised and wrapped as untrusted data ([AI-SAFETY.md](AI-SAFETY.md#plugin-context-in-chat)). A provider that throws is reported by error code only. The message records which providers ran, with what outcome, and the exact text each sent block carried (already scrubbed and within the budget), shown under the reply as plugin-supplied untrusted data. With citations on, blocks carry `[P1-<tag>]` labels with the reply's random tag, which plugins never see, so plugin text cannot forge a citation.
- **Bus** (`server/services/plugin-api/plugin-bus.js`): a link exists only when both manifests declare it (the provider's `provides` or `emits`, the caller's `requests` or `subscribes`); anything else is refused (403 `undeclared`). The bus binds each endpoint to its plugin and tells the handler who called (`from`), which the caller cannot set. Only JSON data crosses, at most 64 KiB, validated against the provider's schema in both directions (objects closed by default, no regex keywords), so no function, object or ctx service of one plugin reaches another, and a plugin cannot gain a capability it did not declare. Requests time out (5 s default, 30 s at most) and are limited per caller (8 in flight, 120 a minute); events are limited per emitter (120 a minute), delivered asynchronously with each listener's failure isolated and at most 32 deliveries waiting per listener. A handler's 4xx message reaches the caller; any other failure is reported as `<plugin>.<method> failed` and logged by code. A disabled or uninstalled plugin leaves the bus at once, even while its routes stay until the restart; each endpoint and worker port is bound to one load of its plugin, so after a reload the old load's code and ports are refused, and a closing port removes only the handlers it registered itself.
- **Confused deputy**: a provider acts with its own capabilities on a caller's behalf (the cards plugin renders for the live-code plugin, which has no `render` capability). That is the point of a declared method, so a provider must treat bus input like any untrusted request: validate it, never run text as instructions or inline tool calls, rate limit expensive work, and use `from` to decide. The owner sees every such link on the Connections tab.
- **Worker threads**: `ctx.services.bus.port()` hands a worker thread a MessagePort; every check runs on the main-thread side, bound to the plugin that made the port, and the thread's handlers and listeners go away when the port closes.
- **Routes** (owner only, under `/api/plugins`): `GET /connections` (providers with the owner's switch and last run, bus declarations, links and counters; never provider text) and `PUT /connections/context` (`{ enabled?, budgetTokens?, timeoutMs?, plugins? }`, validated; audited as `plugins.context.update` with the changed keys and the plugin switches).

## Web Fetches (`web` capability)

A plugin that declares `web` can fetch a public web page as text (`server/lib/safe-fetch.js`, `server/services/plugin-api/plugin-web.js`; [ADR 0029](decisions/0029-reference-knowledge-in-the-plugins-own-memory-scope.md), [PLUGINS.md](PLUGINS.md#web-pages-web-capability)). The URL comes from the owner or from what the plugin reads, so the fetch is built against SSRF:

- **Where**: `GET` over `http`/`https` on the default ports only; a URL with a user name or password is refused. The host must be public as written (no loopback, private, link-local, carrier-grade NAT, unique-local or multicast address in any spelling the URL parser accepts, no `localhost`, no single-label or local-only name such as `.local`, `.internal`, `.lan`) and as resolved: the check runs in the connection's own DNS lookup and refuses the connection when any resolved address is not public, so the address checked is the address connected to and a name that rebinds between a check and the connection gains nothing. Redirects are followed by hand, at most 5, each checked the same way; a plugin can hold them to named hosts (`redirectHosts`, `redirect-refused` 403 otherwise), as the knowledge plugin does (Wikipedia within `*.wikipedia.org`, a page within its own host). There is no allow-list for private addresses: this capability is for the public web only.
- **How much**: one deadline for the whole exchange (15 s default, 30 s at most), the body read up to a cap after decompression (2 MiB default, 5 MiB at most; gzip, deflate and br decoded as they stream, so a compression bomb stops at the cap; a declared length over the cap is refused unread). Only text types are returned (`text/*`, JSON, XML, XHTML); anything else is a 415. 60 fetches a minute and 4 at a time per plugin.
- **What it sends**: a User-Agent naming void-server, the plugin and the project URL, the plugin's `accept` (one header value, no line breaks), `accept-encoding`, and nothing else: no cookies, credentials or headers of the plugin's choosing, and no connection reuse between fetches.
- **Logs**: one line per fetch with the host, path, status and time (as other outbound requests); never the body.
- **Residual risk**: a public host that proxies onward to a private one is outside any client-side check. The answer is someone else's text: plugins treat it as untrusted ([AI-SAFETY.md](AI-SAFETY.md#untrusted-input-sanitizer)).

## Plugin Memory Scopes (`memoryScope` capability)

A plugin that declares `memoryScope` writes memories, but only into its own scope, `plugin:<short-name>` (`server/services/plugin-api/plugin-memory-scope.js`): it can add memories there (all or none), read and search them (the search runs over that scope alone), and record that one of its memories supersedes another of its own (403 for any memory outside the scope). It cannot edit any memory or reach another scope; `remove(ids)` deletes only memories in its own scope (one outside it refuses the whole call with 403), for what the owner asked to forget and to undo a write whose next step failed. Text it marks `untrusted` gets the source `web`, which the server treats like a peer's memory ([Memories From Someone Else](#memories-from-someone-else)). Plugin scopes are scoped memories, so they never leave the server ([Scoped Memories Stay Local](#scoped-memories-stay-local)), and chat recall never reads them on its own: a plugin offers them to chat only through its chat context provider.

## Plugin Federation Messages and Peer Chat

The `federation` capability lets a plugin send its own messages to federation peers and answer theirs; peer chat (`plugins/void-plugin-chat`) is built on it. Design: [ADR 0031](decisions/0031-federation-chat-plugin.md).

- **Sealed by core** (`server/services/plugin-api/plugin-federation.js`, `FederationService.sealMessage`): each message is encrypted to the peer's server key (`nacl.box`, Ed25519 keys converted to X25519) and the ciphertext signed with this server's key; nothing is sent signed-only, and a peer without a key on record cannot be written to. The plugin never handles a key. No forward secrecy: a later leak of a server's `data/federation/identity.json` exposes recorded traffic to and from it.
- **Opened by core** (`server/services/federation/secure-message.js`, shared by `POST /api/federation/message` and the relay): a known peer, the signature checked against the key on record, not blocked, at most 5 minutes old, accepted once; malformed envelopes are a 400 before any key is used. Plugin messages and their replies are encoded base64 (linear time, sized for the 32 KiB limit plus envelope); every other type stays base58, and an envelope whose encoding does not match its type is refused. The handler's `from` comes from that peer record, never from the payload. A plugin message reaches only the plugin with the same short name, and only a kind it registered (at most 10); payloads are JSON objects of at most 32 KiB, replies 8 KiB, handlers 10 s. A handler's non-4xx failure is reported to the sender as `<plugin>.<kind> failed` and logged by code.
- **Sealed answers**: the answer to a plugin message (the reply, or the handler's refusal code) goes back sealed the same way: encrypted to the sender, signed by the receiving server, naming the nonce of the message it answers. The sender accepts it only when it verifies against that peer's key on record and names that message; anything else, such as an answer in the clear, one sealed by another server or the answer to an earlier message, is `unconfirmed`, never delivered. A server or relay hub on the path can therefore drop an answer but cannot fake a delivery, a reply or a refusal. Transport failures before the peer's server opens the message (unreachable, unknown to the peer, a non-2xx) are reported as failures and are unauthenticated.
- **Owner's grant** (`server/services/plugin-federation-settings.js`, `data/config/plugin-federation.json`): a plugin with this capability speaks for the server (its messages are signed by the server's identity), so a user-installed plugin may message peers only once the owner turns it on in **Plugins › Connections**; built-in plugins may until turned off. Until then federation looks off to it (no identity, no peers, `send` answers `not-allowed`) and messages for it are answered `not-accepted`, as for an unregistered kind. Changes are audited as `plugins.federation.update`.
- **Relay**: a relay-only peer that is on the relay now gets the same envelope as `relay:sealed`, and only from a hub that listed the `sealed` feature at registration (an older hub is never sent one: the send fails at once). The hub cannot read or alter the envelope or the sealed answer (a changed request fails the signature, a changed or made-up answer is `unconfirmed`); a hub that takes one and never answers costs one timeout, also `unconfirmed`, and leaves nothing waiting. Relayed sealed messages are rate-limited per sender (`FEDERATION_RATE_LIMIT_MAX` per window) before they are decrypted; the receiver refuses an envelope whose sealed sender is not the sender the hub names, and opens only plugin messages this way (memory and audio requests keep their own relay gate). The key of a peer first seen on the relay is still the hub's word, so such a peer is never `verified` without the owner.
- **What a plugin sees**: peers that are not blocked, with server ID, advertised name, trust level, public key and whether they are reached directly or through the relay; no addresses or health. Nothing is read while the federation feature is off or the owner has not allowed the plugin.
- **Peer chat policy**: off until the owner turns it on (every chat message refused while off); then only peers at `verified` or `trusted` plus peers the owner allows by hand (bound to the peer's key at that moment), or only allowed peers; per-peer block; messages up to the owner's limit (2000 characters by default, 100-8000); at most 6 a minute and 30 an hour per peer by default (in memory); 2000 messages per conversation and 200 conversations. The sender of a refused message hears the same words whether chat is off, it is blocked or it is not allowed.
- **Untrusted text**: received messages have control, bidirectional-override and invisible characters removed, their injection signals recorded (codes only in the log), and are rendered as plain text (no markdown, HTML or links). They are never sent to a model, chat context or memory. Saving one as a memory is an owner click that writes it through `POST /api/memories` with source `federation`, so it is wrapped as untrusted data when a model reads it and never exported as this server's own.
- **Outbound**: the owner can write only to peers who pass the same policy; a message the secret scrubber flags (`secretKinds`: registered secrets, key shapes, seed phrases) is refused with 422 before anything is kept or sent; at most 30 sends a minute.
- **Routes** (owner only, under `/api/peer-chat`): see the [plugin README](../plugins/void-plugin-chat/README.md#routes). Audited as `plugin.chat.*` with ids, lengths, statuses and changed keys, never message text. No notification, sound, badge or read state: a received message emits `chat:message` with the peer's server ID only, to the owner's sockets.
- **Storage**: `data/void-plugin-chat/settings.json` and `conversations/<serverId>.json`, written atomically, 0600; server IDs from requests pass `assertSafeId` and paths `resolveInside`.

## Named Secrets

`server/services/secrets-service.js` keeps named secrets (API tokens for plugins and integrations) in `data/secrets.json`, written atomically with mode 0600. Each record holds `name`, `description`, `createdAt`, `updatedAt` and `ciphertext`.

- **Encryption**: the wallet helpers in `server/services/wallet/encryption.js`: AES-256-GCM with a fresh 64-byte salt and 16-byte IV per value, and a per-value key derived with PBKDF2 from the random key in `data/.secret-key` (0600). The GCM tag is checked on every read, so a tampered or foreign record fails with "could not be decrypted" instead of returning garbage. Sharing the wallet key keeps one key file to back up; as with wallet seeds, anyone who can read both `data/.secret-key` and `data/secrets.json` can decrypt them, so back up and protect `data/` as a whole.
- **Names**: `^[A-Za-z0-9_.-]{1,80}$` for core secrets; plugin secrets are stored as `<plugin>/<name>`.
- **Routes** (owner only): `GET /api/secrets` returns metadata only; `PUT /api/secrets/:name` with `{ value, description? }` sets or replaces a value (at most 64 KiB) and returns metadata; `DELETE /api/secrets/:name` removes one. No route returns a value. The owner can manage a plugin's secret by its full name, URL-encoded (`void-plugin-x%2FAPI_KEY`).
- **Plugins**: the `secrets` capability gives `ctx.services.secrets`, scoped to the plugin's namespace (see [PLUGINS.md](PLUGINS.md#capabilities)). A plugin cannot name a secret outside it.
- **Scrubbing and audit**: values are registered with the scrubber when set or read, so they never appear in logs, error responses or AI prompts. `secret.set` and `secret.delete` are audited with the name only.
- **UI**: Settings → General → Secrets adds, replaces and deletes secrets and shows only metadata.

## MCP Server

The MCP server ([MCP.md](MCP.md)) is off until the owner enables it in Settings › General › MCP. Its HTTP endpoint `/api/mcp` is the one API path where the owner gate takes a different credential: `server/middleware/mcp-auth.js` rate limits it, then requires a loopback socket peer (`req.socket.remoteAddress`; forwarding headers can only deny), a loopback `Host` and `Origin`, a `Sec-Fetch-Site` of `same-origin` or `none` when a browser sends one, MCP enabled, and the MCP key from `data/mcp/.key` (compared with `safeEqual`). The owner key does not open it and the MCP key opens nothing else. `memory_add` and other write tools need the separate `allowWrite` grant. The stdio entry (`scripts/mcp-stdio.js`) needs no key, since the local user who launches it can read `data/` anyway, but obeys the same config. Tool calls are audited without their arguments.

## API Explorer

`GET /api/system/routes` and `GET /api/system/openapi.json` ([API.md](API.md)) are owner-only (owner gate, and the system router checks `requireOwner` again). They list every route with the access it needs, derived from the gates themselves, so the owner can check the public surface at a glance; they expose paths, methods and summaries only, never keys, config or data. The curl examples in Settings › API name credentials as `$VOID_OWNER_KEY` / `$VOID_MCP_KEY` placeholders and never contain the real key.

## Optional Features

Settings › Features (`GET /api/features`, `PUT /api/features/:id`, both owner-only) switches the wallet, federation, IPFS, audio, browser profiles, renders, walkthroughs and image generation on and off. `server/middleware/feature-gate.js` runs right after the owner gate and answers every API route of a feature that is off with `404 { success: false, error: 'Feature disabled' }`, so callers that are not the owner still get 401 and learn nothing about which features exist. A route under two features (IPFS or audio routes inside the federation API) needs both on. Turning a feature off never reads, moves or deletes its data: the wallet keeps its encrypted seeds in `data/wallets/` and they are usable again the moment it is back on. Switching federation off also drops the relay connection and suspends peer discovery, peer health checks and DHT refresh, so the node stops answering peers. On a bootstrap or lite node federation and the wallet are locked on (`PUT` answers 409). Every change is audited (`feature.enable`, `feature.disable`, `feature.reset`).

## Dashboard Layout and Widgets

- **Layout route**: `GET`, `PUT` and `DELETE /api/dashboard/layout` are owner-only (owner gate, and the router checks `requireOwner` again). `PUT` bodies are capped at 16 KB by the app-wide JSON parser (`CORE_BODY_LIMITS` in `server/middleware/body-parser.js`, 413 beyond) and validated strictly (`server/services/dashboard-layout.js`): at most 100 entries of `{ key, size, hidden }`, keys matching `core:<id>` or `void-plugin-<name>:<id>`, sizes `sm`/`md`/`lg`, no unknown fields or duplicate keys (400). Keys never become file paths; the layout is one file, `data/config/dashboard-layout.json`, written atomically. Layout changes are cosmetic and not audited.
- **Plugin widgets**: a manifest widget's `component` must match `^[A-Z][A-Za-z0-9_]{0,63}$` and is looked up only among the plugin client entry's own `componentMap` keys and exports (`Object.hasOwn`, so `constructor` or `__proto__` never resolve), so a manifest cannot point the client at an arbitrary module or path. Malformed widgets are dropped at load with a logged warning. Widget code is plugin client code like its pages (same bundle, same trust); each widget renders inside its own error boundary.

## Soundtrack Analysis

`GET /api/audio/library/:trackId/analysis` is owner-only (owner gate) and part of the audio feature. The track id must be a plain id (`[A-Za-z0-9_-]`, `server/lib/safe-path.js`) before it touches the file system, and only `data/audio/library/<id>.<known audio extension>` is read. Files over 256 MiB are refused and at most 330 seconds are analysed. Non-WAV audio is converted by ffmpeg run with an argument array into a private temporary directory that is removed afterwards; the analysis never downloads ffmpeg. The cache under `data/audio/analysis/` is keyed by the sha256 of the audio bytes and holds only derived numbers.

## Snapshots

Full snapshots (see [DATA.md](DATA.md#snapshots)) copy `data/`, so each one holds the owner key, `.secret-key`, `secrets.json` and the encrypted wallets: anyone who can read a snapshot can decrypt what `data/` can.

- **Permissions:** snapshot directories are 0700 and files 0600, set with an explicit `chmod` after creation so a permissive umask cannot loosen them. The original modes are kept in the manifest and come back on restore.
- **Owner only:** every `/api/backup/snapshots` route checks the owner (on top of the `/api` owner gate). Ids must be a snapshot timestamp (`YYYY-MM-DDTHH-MM-SS-mmmZ`), so no id can name a path; manifest paths are checked before any file is read or written.
- **Restore:** refused while a backup, snapshot or restore runs and for a snapshot that fails verification. It takes a safety snapshot first, writes each file through a temp file beside its target (renamed over the target, except a published record file, which is put in place with a no-clobber hard link so an existing record is never replaced; the record log is only appended to), never writes through a symlinked directory, never rewrites or deletes the append-only audit log or a published record (it adds record files `data/` lacks and appends the snapshot's missing lines to the record log), and deletes other files only when asked. Each request is audited with counts, not contents.
- **Mirror:** the mirror directory gets the same 0700 / 0600 snapshots, but where it lives (an external drive, a network share) and who else can read it is the owner's responsibility. Use a disk or share only you can read, and encrypt it if it leaves the machine.
- **Symlinks** in `data/` are never followed when taking a snapshot.

## Pre-commit Secret Scanning

A pre-commit hook scans staged files for secrets before allowing commits.

### Installation

```bash
bash .githooks/install-hooks.sh
```

### Detected Patterns

- AWS access keys and secrets
- GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_)
- OpenAI API keys (sk-*)
- Anthropic API keys (sk-ant-*)
- Slack tokens (xox*)
- Google API keys (AIza*)
- Private key headers (-----BEGIN * PRIVATE KEY-----)
- Generic secrets (password=, secret=, api_key=, etc.)
- JWT tokens

### Configuration

- **Patterns**: `scripts/lib/secret-patterns.txt`
- **Allowlist**: `.githooks/secrets-allowlist.json` (tracked, shared); an optional untracked `config/secrets-allowlist.json` is merged in for machine-local entries. The hook works when either is absent.

### Bypass (Not Recommended)

```bash
git commit --no-verify
```

## Hidden-Content Scan

`server/lib/content-scan.js` checks code we didn't write for content a reviewer reading it would miss:

| Finding | Severity | Why |
|---------|----------|-----|
| `bidi-control` | error | Unicode direction overrides (U+202A-202E, U+2066-2069) make code display differently than it runs |
| `symlink-escape` | error | A symlink pointing outside the scanned tree can read or overwrite files elsewhere |
| `invisible-char` | warn | Zero-width, soft-hyphen, word-joiner, BOM (other than at the start) and tag characters; joiners inside emoji sequences are allowed |
| `encoded-payload` | warn | A base64 or hex run of 200+ characters, the usual shape of a smuggled payload (lockfiles and source maps exempt) |
| `binary-file` | warn | A binary that isn't a known image, audio, video, font or PDF type |
| `submodule` | warn | `.gitmodules` or a gitlink, which pulls in code from elsewhere |

- **Plugin install and update:** the downloaded code is scanned before it reaches `data/plugins/`. Errors refuse the install. Warnings are logged and shown in the plugin manager. An update installs beside the live plugin and swaps in only on success.
- **PR Checks:** `scripts/scan-diff.js` scans what the PR adds (added lines, new symlinks, binaries and submodules), and errors fail the check.
- **Locally:** `npm run scan` (default `origin/main...HEAD`), `npm run scan -- --tree <dir>`, `npm run scan -- --tracked`; `--strict` makes warnings fail too.

## Leak Check (Public Boundary)

`scripts/leak-check.js` keeps private details out of anything that gets pushed. The hooks installed by `bash .githooks/install-hooks.sh` run it at three points:

| Hook | Check |
|------|-------|
| `pre-commit` | Tracked files under `plugins/`, `server/`, `client/src/`, `docs/`, `scripts/` and `.claude/skills/`, the root docs (`README.md`, `CHANGELOG.md`, `UPGRADING.md`, `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`) and `client/AGENTS.md`, plus the git identity |
| `commit-msg` | The commit message (git comment lines ignored) |
| `pre-push` | Every pushed commit: message, author/committer names and emails, and added diff lines; plus the git identity and the push remote URL |

Built-in patterns flag absolute home-directory paths, local debug ports and wallet-address-like strings. Private literals come from `.leakcheck.local` in the repo root (gitignored; linked worktrees fall back to the main checkout's copy). Start from the example:

```bash
cp .leakcheck.local.example .leakcheck.local
```

```
# One literal per line, case-insensitive; all-digit entries match whole numbers only
example-handle
example-private-repo

# Optional: author and committer must match one of these
identity: Example Name <name@example.com>

# Optional: the push remote URL must contain one of these
remote: github.com/example-org/
```

The checks fail closed (a missing `node` or an unreadable range blocks the commit or push) and have no bypass flag. Run them by hand with:

```bash
npm run leak-check                                     # tracked files
node scripts/leak-check.js --commit-msg <file>         # a commit message
node scripts/leak-check.js --range origin/main..HEAD   # commits (git rev-list arguments)
node scripts/leak-check.js --identity --remote-url <url>
```

## API Key Handling

API keys for AI providers are stored encrypted in `data/ai-providers.json`:

```javascript
{
  "openai": { "encryptedApiKey": "..." },
  "anthropic": { "encryptedApiKey": "..." }
}
```

Keys can also be provided via environment variables:
- `OPENAI_API_KEY`
- `ANTHROPIC_API_KEY`
- `GOOGLE_API_KEY`
- `SOLANA_RPC_URL`
- `JUPITER_API_KEY`

## Federation Security

Federation is described in full, as the code stands, in [FEDERATION.md](FEDERATION.md#security-model): access per route, auth modes, trust levels, request proofs, the relay's limits, residual risks and every setting. This is the summary.

### Authentication & Authorization

- **Who may call what**: `/api/federation/*` is outside the owner gate, because other servers call it. Three routes are public in every mode (`GET /manifest`, `GET /identity`, `POST /ping`); every route that is not peer protocol or a public read carries `requireFederationRole('admin')`: peers and trust, DHT and relay settings, sending and verifying, sync, publish, bootstrap push and fetch, audio import, IPFS pin, unpin, import and publish, and the marketplace writes. The admin role is the owner, a local caller, or `FEDERATION_ADMIN_TOKEN` once an auth mode is set, and it is required in every `FEDERATION_AUTH_MODE`, `off` included. [FEDERATION.md](FEDERATION.md#access-control) has the route table, made from the router and checked by a unit test
- **Auth modes**: with `FEDERATION_AUTH_MODE` off (the default) the public reads and the peer protocol answer anyone, and each route's own gates (admin role, trust level and request proof, wallet proof, signed announcement) decide. Any other value requires a token (`FEDERATION_AUTH_TOKEN` for the peer role, `FEDERATION_ADMIN_TOKEN` for admin), a local caller or the owner on every route but the three public ones. No void-server sends a federation token, so that mode shuts out other void-servers: it locks the API down to the owner and to clients given the token ([FEDERATION.md](FEDERATION.md#auth-modes-and-tokens))
- **Local callers**: a local caller has the admin role, so "local" means all of: a loopback connection, no forwarding header (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) naming a client elsewhere (or, with `TRUST_PROXY`, a loopback address from the trusted chain), a `Host` that names this machine, a loopback `Origin` when one is sent, and a `Sec-Fetch-Site` of `same-origin` or `none` when one is sent. A same-host reverse proxy, a DNS-rebinding page, a cross-site post and a browser request from another site, another port on this machine or a sandboxed frame (even a `GET` without `Origin`) do not qualify. `FEDERATION_AUTH_ALLOW_LOCAL=false` turns it off
- **Trust Gating**: memory and audio transfers between peers require `verified` or `trusted` peer trust level, over REST (`/memories/export`, `/memories/import`, `/audio/export`), encrypted `/message` types and relayed data messages alike. The requesting peer proves its `requesterId` in every auth mode with its server key's signature over the request itself: the recipient's server ID, the method and path, a timestamp and a nonce. The proof is therefore useless at another server or on another route, expires after 5 minutes and is accepted once; an encrypted `/message` is accepted once while fresh. The unbound `{serverId, timestamp}` signature of releases up to 0.17.5 is refused unless `FEDERATION_ALLOW_LEGACY_PEERS=true`; `FEDERATION_ALLOW_UNSIGNED_PEERS=true` (auth mode off only) admits a request with no signature at all, from peers older than 0.17.0. The two switches admit different releases and neither includes the other. See [FEDERATION.md](FEDERATION.md#trust-gating)
- **Export integrity**: a memory or audio export is accepted only from the server that made it (the peer that was asked, or the peer that pushed it), and each item must be one its signed manifest lists: the importing server recomputes the item's content hash and a digest of all its fields, and the wallet signature must cover that digest. A requesting peer can set an export's documented filters only, never its signing wallet or whether it is signed. See [FEDERATION.md](FEDERATION.md#what-an-import-checks)
- **Supersession between servers**: an export's signed manifest may list `supersessions` between the sender's own memories. These are links only, between ids of `shared` memories the sender owns, and they are never written on arrival. The receiver keeps at most 1,000 well-formed pairs whose newer memory it held from that export. The receiver takes at most 1,000 pairs whose newer memory the export carries (new, pending or imported before). They map to that peer's import ids, so they can never name the receiver's own memories, and they wait in `data/memories/graph-review.json`. Once both memories are in the graph, each becomes a Graph review item for the owner, or is dropped unless both memories' recorded provenance (`federationSource`, `federationKey`, written when the owner approved them) is that peer and the peer is still held with the key that signed the export. An import's id is never the test. A pair a later export no longer lists is dropped while waiting or pending; one the owner accepted stays and is put back to the owner. Entities and other links never leave a server.
- **Server IDs follow keys**: an ID of the derived form (`void-` and 8 hex digits) must be the one its public key gives (the first 8 hex digits of its SHA-256). Every ID is `void-` and 1 to 64 of `a-z`, `0-9` and `-`, so no two share an import prefix. Any other ID is bound to the first key it is recorded with: the relay hub names itself. A bootstrap node of the configuration is recorded from its own endpoint only, and its answer there replaces a relay-only record a relay user registered under its self-named ID first. A report that breaks this is never recorded, and a stored one is left out on load, each with a notification. A protected bootstrap node is kept, with a notification. A self-chosen ID could otherwise name another peer's imports (`fed_<id digits>_...`). See [FEDERATION.md](FEDERATION.md#supersession-between-servers)
- **Peer verification**: a peer becomes `verified` only when the owner verifies it (`/verify-peer`) or sets the level by hand. The server sends the peer a random challenge made for that one request and accepts only a signature over that challenge and both server IDs that matches the public key already on record, so an answer cannot be replayed, redirected to another peer or reused at another server. No route lets a caller raise its own or anyone else's trust: `/verify/respond` only signs, and the self-service `/verify/challenge` and `/verify/complete` routes were removed (see [FEDERATION.md](FEDERATION.md#verification), which also covers peers on older releases). Releases up to 0.17.5 gave that level without checking a signature, so updating resets such peers to `seen` until they are verified again (core migration `011`)
- **Blocked peers**: a block is refused at every trust check (export, import, encrypted and relayed messages, sync), also with trust gating off, and survives bootstrap, relay joins, DHT announcements, verification, health checks, removal of the peer and restarts; only the owner's unblock lifts it. Peers and their trust live in `data/federation/peers.json`, which every check reads; Neo4j holds a copy reconciled from it (see [FEDERATION.md](FEDERATION.md#where-peers-are-stored))
- **Token-gated routes**: `/gated/memories/*` and `/gated/audio/*` require a signed, single-use challenge from the wallet (`POST /token-gate/challenge`) before the balance is checked; an `X-Wallet-Address` on its own is refused. A balance the RPC cannot give is never read as 0: the wallet's last known balance is used (stale) for at most an hour, and without one the route answers 503, so an RPC outage never closes a gate on a made-up 0. Only a wallet proof on a gated route or this server's relay wallet makes a balance last known, never the anonymous `GET /token-gate/check` (10 requests a minute per client), so a caller cannot evict those entries; failed reads are reused for 10 seconds, 429s are not retried and each RPC request stops after 8 seconds, so keeping the RPC rate-limited holds a moved balance's old tier for an hour at most. Tokens open the exports only: the gated import and sync routes also require the admin role, like their ungated twins
- **Sealed plugin messages**: the one kind of peer-to-peer traffic the relay hub carries. It is encrypted to the recipient and signed by the sender, so the hub can neither read nor forge it, and only plugin messages are opened from it ([Plugin Federation Messages and Peer Chat](#plugin-federation-messages-and-peer-chat))
- **Relay sign-in**: this server signs in to the relay hub by signing `{action: "federation:auth", timestamp, serverId}` with one of its wallets. The hub checks the signature and the wallet's $CLAWED balance and returns a session token, kept in `data/federation-session.json` until an hour before the expiry the hub gave it, or until the hub rejects it (changing the auth wallet clears it); those checks and the token's lifetime are the hub's, not this code's. The hub names the sender of relayed messages and reports the key of peers that join, so a peer first seen on the relay is recorded under the key the hub reported; data still needs a request proof and a trust level that only the owner can give a relay-only peer ([FEDERATION.md](FEDERATION.md#what-the-relay-does-not-do))
- **Federation Overview**: `GET /api/federation/dashboard` needs the admin role: it names the relay wallet, its $CLAWED balance and which peers this server syncs with and when. It is read only; its one outside call is the token gate's cached balance read for that wallet; every part has a 3 second limit, and a part that fails answers a fixed reason, never the service's error text (an RPC URL may carry an API key) ([FEDERATION.md](FEDERATION.md#federation-overview))
- **Public status routes**: `/relay/status`, `/status` and the `/peers/neo4j` reads answer anyone, so for a caller without the admin role they leave out the wallets this server holds, the relay auth wallet with its balance and tier (no balance lookup is made), and the reason a peer was blocked
- **Imported audio tracks**: a track from a peer is code, and its id used to become a file name. `server/services/audio-library-service.js` now builds every track path itself and refuses an id that is not one plain segment (`assertSafeId`, then `resolveInside` the library), in every function, so a traversal cannot be reached through any caller (HTTP routes, the renderer, plugins, federation). `server/services/federation/audio-sync-service.js` checks each incoming track (plain id, code size, mood, content hash, wallet signature), stores it under a hash-derived id (`fed_<24 hex>`), records the signed manifest's server as its source and marks it `review: pending`; a pending track is not played by the UI, rendered or exported until the owner approves it ([FEDERATION.md](./FEDERATION.md#sharing-audio)). This holds for `POST /audio/import`, peer sync, and `audio_share` over `/message` or the relay

### DHT Security

- **Signed Announcements**: DHT announcements need the node's Ed25519 signature (unless `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS=false`); an unsigned description of a node can add it, never change it
- **Node ID Verification**: `nodeId` must equal `sha256(publicKey)` to prevent spoofing
- **Timestamp Validation**: an announcement is refused when more than 5 minutes old or a minute ahead. Within that window the same announcement can be delivered again; it only repeats what the node said
- **SSRF Protection**: every request to a peer goes through one endpoint check at the point of use: loopback, private, link-local, unique-local and unspecified addresses (IPv4 and IPv6, in every notation), local names and URLs with credentials are refused, and redirects are not followed. A name is resolved when the connection is made: a request is refused when any address the name resolves to is not public, and the connection uses only the addresses that were checked, so DNS rebinding cannot swap in a private one ([FEDERATION.md](./FEDERATION.md#ssrf-protection))
- **Routing table and peer addresses**: an unsigned description of a node (a `find-node` answer, a requester) can add a node and never changes or removes one; a known peer's address changes only by the owner or by an announcement signed with the key on record ([FEDERATION.md](./FEDERATION.md#address-changes))

### Rate Limiting & DoS Protection

| Resource | Limit | Configuration |
|----------|-------|---------------|
| General federation | 60 req/min | `FEDERATION_RATE_LIMIT_MAX` |
| Memory imports (`POST /memories/import`) | 10/min | `FEDERATION_RATE_LIMIT_MEMORY_MAX` |
| Messages and audio imports | 5MB | `FEDERATION_MAX_BODY_SIZE` |
| Memory imports | 10MB | `FEDERATION_MAX_MEMORY_IMPORT_SIZE` |
| Other federation routes | 100 kB | Core JSON default |

Core JSON bodies are capped at 100 kB unless `server/middleware/body-parser.js` lists the route (the federation limits above, media/audio code checks, image generation). `POST /api/backup/restore/upload` (an uploaded Neo4j export, up to 64 MB) and `POST /api/ipfs/pin/file` (raw bytes, up to 100 MB) read their own bodies after the owner check. `POST /api/ipfs/pin/directory` only pins an existing directory inside `data/`, resolved through symlinks.

### Scoped Memories Stay Local

A memory scoped to a space, a person or a plugin (see [MEMORIES.md](MEMORIES.md#scopes)) never leaves the server: federation export (`/memories/export`, delta sync, the gated export, relay publish and bootstrap push all use the same export), IPFS pinning (single, collection, auto-pin), publishing to a pinning service and the marketplace top list only include `shared` memories. Pinning or publishing a scoped memory is refused. A memory that was pinned while shared stays pinned if its scope changes later; unpin it first.

Within the server, scopes separate recall contexts (a chat's space, an MCP or plugin call naming a person); they are not an access-control boundary between callers the owner has already authorised.

### Memory Graph Views

`GET /api/memories/graph`, `/graph/overview`, `/graph/timeline`, `/graph/clusters` and `/graph/path` (the Visualization tab, [MEMORIES.md](MEMORIES.md#visualization-tab)) are owner-only like the rest of `/api`, read-only and bounded: at most 5,000 memories in the graph and in a clustering run (of every memory or of one scope: a category of at most 1,000 characters and checked dates, passed as query parameters), 120 overview groups and 2,000 links between them (two aggregations over the whole graph that read at most 20,000 group pairs; the links are reused until a group or the relationship count changes, and callers at the same time share one run), timestamps read without ever handing an unreadable string to Cypher's `datetime()` (`server/lib/neo4j-time.js`), so one bad timestamp cannot fail a query, 400 timeline buckets and 200 events, a path of at most 8 steps (the depth is a checked integer written into the Cypher pattern, since Cypher takes no parameter there; every other value is a query parameter). Answers carry 200-character previews, never embeddings or whole memory text; the graph also carries entity names and kinds (at most the 500 most named) and the links the owner revoked (flagged, hidden by default), which the owner already sees on the Inbox and in the memory editor. The cluster run (k-means over the embeddings, in the server process) yields to the event loop every two million multiplications (about 15 ms on 5,000 768-dimension vectors), runs once per `k` and `limit` at a time, and is reused until the memories change (the newest 8 answers are kept), so repeated requests wait for the running one or get the cached one instead of stacking up. Timeline record events are only those the record's lineage accepts: a patch or withdrawal signed by anyone but the record's author is held but not shown as one, and notes show their signer. The routes write nothing and are not audited.

### Published Records

A shared memory can be published as a signed, content-addressed record ([ADR 0014](decisions/0014-published-memory-records.md), [MEMORIES.md](MEMORIES.md#publishing-a-record)).

- **Owner only.** Publishing, publishing again, patching, withdrawing, notes, restoring to the graph, import by CID and keeping a withdrawn import are owner routes (`requireFederationRole('admin')`). With the federation feature off they answer the feature-off 404; with the wallet or IPFS feature off, or no wallet, publishing answers 409 saying which.
- **What a record holds.** Only a `shared` memory is published, and a record carries only its text, context, category, tags, importance, stage and timestamp, with the author's key, time, links to other records and an optional note: no memory ids, embeddings, chat ids or paths.
- **Signatures and verification.** A record is signed by the default signing wallet over `void-record:v1:` and the SHA-256 of its canonical bytes. Every record, own or received, is checked before it is pinned or stored: at most 64 KiB, the exact fields of its kind, canonical bytes, an Ed25519 signature of exactly 64 bytes with S below the group order (one byte form per signed record), an author key that is not a small-order point, and bytes that hash to the CID asked for.
- **Authority.** Only the root's author can patch or withdraw a record; a patch or withdrawal by any other key, or a patch signed after the withdrawal, is stored but not counted. A note counts from anyone and is shown with its author.
- **Nothing is changed or deleted.** The record store only writes new object files and appends to its log; an own record has no drop path, and every unpin path (the IPFS service's `unpin` and Pinata unpin, the memory unpin, `DELETE /api/ipfs/pin/:cid`) refuses its block in any CID spelling (409). A snapshot restore never replaces a record file ([Snapshots](#snapshots)). The owner can still delete files by hand: permanence across the network comes from other servers' copies.
- **Imported records are untrusted.** A record from someone else waits in the memory inbox, keeps the source `record`, reaches models only as untrusted data, and cannot be published as the owner's own (409) ([Memories From Someone Else](#memories-from-someone-else)).
- **Audit.** `federation.record.publish`, `republish`, `patch`, `patch-record`, `withdraw`, `annotate`, `restore`, `import` and `keep`, with ids, CIDs, outcomes and a note's length, never its text.

### Memories From Someone Else

A memory whose source is `federation`, `marketplace`, `record` or `web` (written by a peer, the marketplace, another author's record, or a web page a plugin fetched) is untrusted data wherever it is used ([MEMORIES.md](MEMORIES.md#memories-from-someone-else)):

- **The mark sticks.** `PUT /api/memories/:id` refuses (400, nothing written) a `source` that differs from such a memory's, including `null` and an empty string, so an edit cannot turn it into the owner's own text and lift it out of the untrusted block in chat. No update sets the source `record` on any memory and Hygiene → Backfill refuses it, since that source alone marks a memory as imported from a record.
- **Not re-exported.** Federation export (`/memories/export`, delta sync, the gated export, relay publish and bootstrap push) leaves these memories out in its query, withdrawn or kept ones included: an export is signed by this server's wallet and names this server as each item's source, so passing them on would vouch for someone else's text, or keep spreading a record its author withdrew. IPFS pinning (single, collection, publishing to a pinning service) refuses them, and auto-pin and the marketplace top list leave them out in the query; a pinned memory file carries no source, so it would read as this server's.
- **Not adopted.** No route turns such a memory into an own one; the owner can only write a new memory with the same text (`POST /api/memories`).
- **Withdrawn imports leave recall in the query.** Recall queries (chat context, `/api/memories/context`, the MCP search, related and recall tools) filter out withdrawn, unkept imports in Cypher, and the results are checked again in the server. The vector index picks its neighbours before the filter runs (2x oversampled), so its list can come back short; nothing withdrawn is returned either way.

### Imports Wait for Review

Memories received from peers (import, delta sync, gated import, relay bootstrap), from an IPFS CID and from a published record (import by CID, or the record mirror with proposals on) are not written to the graph. They are held in the memory inbox (`data/memories/inbox.json`, capped at 200 pending items; new proposals are refused while it is full) and are neither embedded nor recalled until the owner approves them. Approving runs the normal create path; an id that already exists is refused (409) rather than overwritten, and a proposed id in the prefix reserved for restored records (`mem_rec_`) is dropped, so a peer cannot pre-empt the memory a record restore writes.

### Mirrored Records

The record mirror ([FEDERATION.md](FEDERATION.md#mirroring-published-records)) fetches other servers' published records on a schedule and stores them.

- **Peer routes.** `GET /api/federation/records/head` and `GET /api/federation/records/:cid` need a peer at `verified` or `trusted` with a request proof, the same gate as memory export. They answer only this server's own records: `head` lists the head of each own author's chain and `:cid` returns the bytes of an own record (404 for any other CID, including a mirrored one, and for anything that is not a record CID). The responses are read-only and make no audit entry.
- **Peers chosen by the owner.** The mirror asks only the peers the mode selects (`trusted` by default, `verified`, or `off`), never a blocked peer or one with no direct address. Requests are signed for the peer and bounded: 64 KiB per record, a timeout per fetch, 500 records per peer per run and a storage budget (256 MiB by default).
- **What a peer cannot make it do.** Every record is checked against its CID, its canonical form and its author's signature before it is pinned or stored; a record by another author than its chain's, or one that does not verify, is not kept. A peer's unsigned head answer only names where to start: it never becomes a resume point until a verified record names it. A peer's own error text is not logged, stored or shown.
- **What a mirrored record can do.** It is stored and pinned. It writes nothing to the graph and, unless the owner turns on `autoPropose` (off by default), proposes nothing to the inbox; with `burnToPropose` also on, only a publish whose verified burn meets its minimum is proposed. With `autoPropose` on, a newly mirrored `publish` from a `trusted` peer is held in the inbox as an untrusted `record` item, as an import by CID would hold it, at most 20 per peer per run, none while the inbox is half full or more, and never for a blocked author. The other effect is on a memory this server imported from the same record: a correction by the root's author is held in the inbox for approval, and a withdrawal marks that memory withdrawn and notifies you; no text changes and nothing is deleted without approval. A patch or withdrawal by anyone but the root's author is not accepted. Text from a record reaches models only as untrusted data, like any `record` import.
- **Owner control.** Settings, drop and block are owner-only. Blocking an author makes the mirror ignore their heads, stops their mirrored corrections and withdrawals from acting on an imported memory (also ones already held) and makes import by CID refuse their records (409); it does not drop what is already held. A drop unpins and deletes a mirrored record only, and never one a memory on this server depends on (the root of a record a memory points at, or a patch or withdrawal of it by the root's author); when the graph cannot be reached it is refused.
- **Audit.** `federation.record.mirror.settings` (the settings after the change), `federation.record.drop` (the CID, bytes freed, whether it was unpinned), `federation.record.drop-author` (the author, count, bytes, and how many were kept), `federation.record.block` and `federation.record.unblock` (the author).

Remote pins of records on Pinata ([FEDERATION.md](FEDERATION.md#pinning-a-record-on-pinata-by-its-cid)):

- **Owner-only.** `GET /api/federation/records/remote-pins`, `POST /api/federation/records/remote-pins/:cid` and `POST /api/federation/records/remote-pins/:cid/check` need the federation admin role. Only a record CID the record store holds can be pinned (400, 404 otherwise).
- **What Pinata gets.** The record's CID, a name (`void-record-<cid>`), the key-values `source` and `kind`, and, only when the node is publicly reachable, its public multiaddresses. The record itself is public on IPFS already. The JWT is sent only to Pinata, as a bearer token; the saved capability answer keeps a 16-hex SHA-256 prefix of it, never the JWT.
- **No re-upload.** The IPFS service's re-upload to Pinata (`pinByHashToPinata`, `POST /api/ipfs/pinata/pin/:cid`) refuses any CID the record store holds, in any spelling (409), so a record never gets another CID.
- **Audit.** `federation.record.remote-pin` (the CID, the API, the job state and whether a job was reused).

### Record Burns

Burning $CLAWED for a published record ([FEDERATION.md](FEDERATION.md#record-burns), [ADR 0027](decisions/0027-record-burns.md)) spends real tokens, so it is guarded more than any other wallet action.

- **Off by default.** `burning` is `false` until the owner turns it on (Federation › Records › Record burns, after a warning, or `PUT /api/federation/records/burns/settings`). While it is off, the quote and burn routes answer 409 and read nothing from the wallet.
- **Two steps, exact confirmation.** `POST /api/federation/records/burns/:cid/quote` reads the wallet's network (genesis hash), the mint and the balance and answers the exact amount, mint, wallet, network and memo. `POST /api/federation/records/burns/:cid/burn` must send that quote's id and repeat the amount, mint, wallet and network exactly (400 otherwise). A quote is single use, lasts 2 minutes, is spent by any attempt (also a refused one) and is voided by any settings change. Burns run one at a time. A burn is refused (409) while the wallet feature is off, when the wallet's RPC is on another network than burns count on, when the balance is short, and for a record no wallet on this server signed; amounts under the minimum for the record's kind or over 100,000,000 tokens are refused (400).
- **The signature is written first.** The transaction is signed, its signature appended to `data/federation/records/burns.jsonl`, and only then sent, so a crash cannot lose the trace of a burn that may have landed. Once it may have been sent, the burn route answers with the signature whatever happens next; the dialog asks for a new quote only on 409 (refused before signing) and otherwise tells the owner a burn may be pending and how to check it.
- **Spending is owner-only.** `PUT /api/federation/records/burns/settings`, `POST .../burns/:cid/quote` and `POST .../burns/:cid/burn` take the owner key, `ADMIN_TOKEN` or an owner sign-in (`requireOwner`); `FEDERATION_ADMIN_TOKEN` and a local caller without the key get 401. The other burn routes (read the settings, a record's burns, scan, name a proof) need the federation admin role. No peer route serves or accepts burns.
- **The network is checked twice.** The quote reads the wallet RPC's genesis hash; the burn reads it again just before signing and refuses (409, nothing signed) when it changed, so switching the wallet RPC inside the quote window cannot burn on another network.
- **Junk cannot hide a burn.** Anyone can make a transaction that lists an author's address with a record's memo. The chain scan writes down only transactions that check out as the author's burn, fetches at most 25 transactions and reads at most 3000 signatures per scan, and resumes where it stopped, so a flood of junk delays a burn but cannot crowd it out. Unchecked proofs are capped at 32 per record; settled ones do not count.
- **Verification trusts no one.** A burn counts only after the finalized transaction is read from the Solana RPC and found to burn the configured mint, by the record's author, with exactly one memo naming that record ([ADR 0027](decisions/0027-record-burns.md)). Signatures named by the owner or found in the author's signature list are only hints. RPC errors are logged by code or name only (an RPC URL can carry an API key).
- **Audit.** `federation.record.burns.settings` (the settings after the change), `federation.record.burn` (the record CID, the transaction, the amount, mint, wallet and network, whether it was sent and its state) and `federation.record.burn-proof` (the record CID, the transaction and its state).

### Memory Signing

Memories and audio tracks shared via federation are signed twice:

- **Manifest**: the export's manifest is signed with the exporting server's Ed25519 key and checked against the key on record for that peer
- **Items**: each item carries an Ed25519 signature by the manifest's `signingWallet` over `void-federation-item:<item hash>`, a digest of every stored field. Import rejects items without a valid one unless `FEDERATION_REQUIRE_SIGNATURES=false`; the older signature over the content hash alone counts only for an export without item hashes, with `FEDERATION_ALLOW_LEGACY_PEERS=true`

### Residual Risks

Not covered, as the code stands ([FEDERATION.md](FEDERATION.md#residual-risks) has the details): the record of accepted proofs lives in memory, so a proof captured in the 5 minutes before a restart can be used once more; request bodies are not signed, so servers should talk over HTTPS; export manifests name neither the server they were made for nor a time limit, so an older export of a peer stays importable where that peer is the expected source; the relay hub's word for senders and new peers' keys; and the built-in bootstrap node (the relay hub's origin) is `trusted` by default.

### Security Configuration

Every federation setting, with its default and effect, is in one table: [FEDERATION.md](FEDERATION.md#environment-variables). The ones that widen access are off by default: `FEDERATION_TRUST_GATING=false`, `FEDERATION_ALLOW_UNSIGNED_PEERS=true`, `FEDERATION_ALLOW_LEGACY_PEERS=true`, `FEDERATION_REQUIRE_SIGNATURES=false`, `FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true` and `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS=false`.

## Owner Key

Every API route is owner-only by default (see Coverage below). The owner is identified by a per-install **owner key** or an **owner password** device session, never by the client's network address.

- **Key**: 256 random bits (64 hex characters) stored in `data/.owner-key` with mode `0600`, created on first start. Back it up with the rest of `data/`.
- **Guard**: `requireOwner` accepts `Authorization: Bearer <owner key>` (compared in constant time). `ADMIN_TOKEN`, when set, is accepted as an equivalent bearer token for scripts (also compared in constant time, here and in `requireLocalOrAdmin`). Plugins receive the guard as `ctx.guards.requireOwner`.
- **Auto-unlock**: `GET /api/owner/key` returns the key only when the TCP peer is loopback, no proxy-reported client address (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) is non-loopback (with `TRUST_PROXY`, the address Express derives from the trusted chain is loopback instead), the `Host` header names this machine (a DNS-rebinding guard) an `Origin` header, when sent, is a loopback origin and a `Sec-Fetch-Site` header, when sent, is `same-origin` or `none` (the app itself, or the address typed into the browser; a page on another site or port, or a sandboxed frame, sends `same-site` or `cross-site`). Clients that send no `Sec-Fetch-Site` (curl, the CLI) are judged by the other checks alone. This is the same check as the federation local caller (`isLocalClient` in `server/middleware/locality.js`, which documents every locality check and its callers). Any other caller gets 403. Browsers on another device unlock by pasting the key into the unlock dialog; `POST /api/owner/verify` checks a key and is rate limited to 10 attempts per minute.
- **Reverse proxies**: set `TRUST_PROXY=loopback` (or an address list) when a proxy on the same host forwards traffic. `TRUST_PROXY=true` is rejected because it trusts the client-controlled `X-Forwarded-For` entry. See [REMOTE-ACCESS.md](REMOTE-ACCESS.md#owner-key-unlocking-owner-only-actions).
- **Rotation**: `POST /api/owner/rotate` (owner only) writes a new key and demotes every owner socket to guest, so they stop receiving owner events; other browsers are asked to unlock again on their next owner-only call (401).
- **Owner password**: optional (Settings → Owner access). `POST /api/owner/login` (rate limited) checks it and issues a per-device session token that every owner check accepts like the key; sessions cannot rotate the key. Details in [REMOTE-ACCESS.md](REMOTE-ACCESS.md#owner-key-unlocking-owner-only-actions).
- **Sockets**: Socket.IO clients present the key or a session token in the handshake and join the `owner` room. All `broadcast` events (core and plugin) go to that room only; guests can connect (to unlock) but receive nothing.
- **Client**: an interceptor installed in `client/src/main.jsx` (`utils/fetch-auth.js`) attaches the stored credential to every same-origin `/api/*` and `/wallet/api/*` request, including plain `fetch()` calls in pages and plugins, and a 401 raises the sign-in dialog. A browser with no stored credential first waits for one `GET /api/owner/key` (the loopback auto-unlock, asked once per page load), so the first requests of a fresh install on the server machine carry the key instead of raising the dialog; every other device is refused by that route and signs in as before. The credential is kept in `localStorage`. Media that must load without a header (an `<img>`/`<audio>` `src`, `window.open`) must instead be fetched and shown through an object URL.
- **Coverage (deny by default)**: `server/middleware/owner-gate.js` is mounted before every route and requires the owner for all `/api/*` and `/wallet/api/*` requests, reads and writes, core and plugin alike. The only public API routes are owner sign-in (`/api/owner/key|verify|login|status`), the federation API (`/api/federation/*`, which peers call and which has its own `FEDERATION_AUTH_MODE` auth; the owner counts as a federation admin) and `GET /api/version`. In-tree plugins can have audience routes listed by name in the same file (`PLUGIN_PUBLIC_ROUTES`): each is one exact method and path under the plugin's API path, opened by the plugin loader only for the plugin loaded from `plugins/` (a user-installed plugin of the same name opens none) and closed when it is disabled. Today that is the three [Live Code Plugin](#live-code-plugin) routes. Pages, static assets and `/health` stay public. A new route is therefore owner-only unless it is added to that list. The owner-only `GET /api/system/health` report lists these public routes, so the owner can see the current list from the Dashboard (see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#system-health-card)).

## Network Exposure

The server listens on `0.0.0.0` (every IPv4 interface), so other devices on the LAN or tailnet can open it. `GET /api/system/exposure` (Dashboard › Network exposure) reports what that reaches and warns in plain language; see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#network-exposure-and-tailscale-https) for each warning.

| Route | Access | What it does |
|-------|--------|--------------|
| `GET /api/system/exposure` | Owner | Bind address and port, the non-loopback interfaces it answers on (classified LAN, tailnet or public), TLS front end (Tailscale HTTPS on, `TRUST_PROXY` set), auth state, federation mode, warnings |
| `GET /api/system/tailscale` | Owner | Tailscale CLI state and whether HTTPS (`tailscale serve`) proxies to this server |
| `POST /api/system/tailscale/serve` | Owner, audited, confirm dialog in the UI | Turns Tailscale HTTPS on (`https://<machine>.<tailnet>.ts.net` to `http://127.0.0.1:<port>`) |
| `DELETE /api/system/tailscale/serve` | Owner, audited | Turns it off |

- **No secrets in the report**: credentials appear only as booleans and counts (password set, active device sessions, `ADMIN_TOKEN` set). The Tailscale status carries the machine's DNS name, the tailnet's DNS suffix and the CLI version, never the account name, node keys or IP list from `tailscale status`. CLI error lines are scrubbed and clipped before they are returned.
- **Commands**: the CLI is found at the macOS app bundle path, on absolute `PATH` entries or in the usual install directories (never a relative path), and run with `execFile` and an argument array (no shell), a 5 s timeout for reads and 20 s for `serve`. The `serve` syntax is chosen from `tailscale serve --help`; an unrecognized CLI is refused rather than sent a guessed command. One change runs at a time.
- **Scope**: HTTPS on port 443 of the tailnet name only. Funnel (public internet exposure) is never offered; when it is found on for this server the report warns. void-server never replaces another target already served at `https://<machine>/` (409), never turns off a target that is not its own, and never installs or signs in to Tailscale.
- **Requests through Tailscale HTTPS** arrive from tailscaled on loopback with the `ts.net` name as `Host`, so the loopback-`Host` check keeps the owner key from auto-unlocking for them; they sign in like any remote device. No `TRUST_PROXY` setting is needed.
- **Test seam**: `VOID_TAILSCALE_FAKE=<scenario>` swaps in a simulated CLI (`server/services/tailscale-fake.js`) for browser checks; the server logs a warning at startup when it is set. Leave it unset in real use.

## Render Isolation

Plugins that declare the `render` capability convert HTML to PNG through `server/services/render-service.js`, which treats the HTML as hostile:

- One shared headless chromium; at most 2 pages render at once.
- Inline scripts may run (animated themes), but **every request except `data:` and `about:` URLs is aborted**: no network, no `file://` and no other local files. The browser also runs with a dead proxy (`--proxy-server=http://127.0.0.1:9`) so preconnects and WebRTC TCP go nowhere.
- WebSockets are closed, WebRTC is restricted to non-proxied UDP only (effectively off), service workers are blocked and popups are blocked.
- `--no-sandbox` is passed to chromium only when `VOID_IN_CONTAINER=1` (set in the Dockerfile, where the user namespace sandbox is unavailable). Outside a container the chromium sandbox stays on.
- If chromium cannot start, callers get an error and the plugin should answer `503 Renderer unavailable`; HTML is still saved.

Generated HTML shown in the client must go in `<iframe sandbox="allow-scripts">` (never `allow-same-origin`) or be shown as the PNG. The MUD plugin also serves turn-card HTML with `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'`, and HTML-escapes all user, library and model text before building a card.

## AI Safety

Details in [AI-SAFETY.md](AI-SAFETY.md).

- **Untrusted input**: memories from federation peers, the marketplace and imported records reach chat between per-call random markers (`crypto.randomBytes`) with an instruction that the text is data; marker characters inside the text are replaced so it cannot close the block early. Plugins pass outside text the same way with `untrusted`. Prompt-injection heuristics flag inbox items (`signals`) and plugin inputs; logs carry signal codes only.
- **Memory recall and citations**: `GET` and `PUT /api/memories/retrieval` ([MEMORIES.md](MEMORIES.md#recall-settings)) are owner-only like all of `/api/memories`; `PUT` validates every field strictly (unknown fields and out-of-range values answer 400, nothing written) and is audited. Graph traversal in search applies the scope and withdrawn-import filters to every memory on a path, not only the one returned, so a memory recall would leave out neither comes back through a link nor links two others. The graph step keeps at most 20 neighbours per seed at each step, so its work is bounded per message however densely memories are linked. Citation labels carry a tag drawn per message from `crypto.randomBytes` (`[M1-k3f9]`); only labels with that tag count, and label-like brackets in memory text are defused before the prompt is built, so a memory (a peer's, say) cannot forge a citation. A citation stores a preview of the memory (at most 280 characters) with the message, in the chat's own files under `data/chats/`. It stays there after the memory is edited, superseded or deleted, until the chat is deleted; chats are owner-only and never federated.
- **Graph reasoning** ([MEMORIES.md](MEMORIES.md#entities-links-and-timelines), [ADR 0021](decisions/0021-memory-graph-reasoning.md)): the entity, timeline, review, reasoning and link routes under `/api/memories` are owner-only like the rest. The model that reads memories for links and contradictions is only ever a preset whose backend is local (Ollama or Splash) and whose resolved endpoint is a loopback or private address (a local backend pointed at a public host is refused), called with fallbacks off, so memory text never reaches a cloud or remote model through this path. A memory from someone else is dated by when this server received it (`receivedAt`), never by the date its sender wrote, both in the prompt and when deciding which of two memories is newer; the review marks it as imported and never offers "someone else's memory replaces yours" as the suggested action (it asks first). Recall marks a memory superseded only by a newer memory the caller could recall (scopes, withdrawn imports). Hygiene merges keep a revoked link from revoking a live one and refuse a merge that would close a supersession loop. Memory text goes into its prompt wrapped as untrusted data; the reply is parsed as JSON with fixed labels and kinds, anything else dropped, and an entity is proposed only when its name is in the memory. Nothing it proposes is written until the owner approves it (review queue capped at 200; full means refused, never dropped). Nothing in this feature deletes a memory: unlinking and revoking set `revokedAt` on the relationship and keep it. Deleting an entity removes the entity node and its links only. Entity names and ids, review and link ids reach Cypher only as parameters; ids are checked (`ent_` + 12 hex, `review_` + 16 hex) before any query. The review file stores memory ids, entity names and the model's one-line reason, never memory text.
- **Output policy**: `/api/policy/*` is owner-only (deny-by-default gate plus `requireOwner` in the router). Rule patterns are validated on save: compile check, 500-character cap, no empty match, a nested-quantifier check and a 100 ms probe against pathological strings run in a `vm` context with a timeout, so a catastrophic-backtracking pattern is refused rather than run on replies. `POST /api/policy/test` logs nothing. The violation log holds rule ids, surfaces, actions, a 16-hex sha256 prefix and the length of the checked text, never the text. Rule changes are audited (`policy.rules.update`).
- **Agent-safety helpers**: tier changes live on a separate `operator` object that message-handling code is never given; a dry-run sender is built without the real send function; the safety log keeps only allowlisted numeric, boolean and enum fields. Plugins get them through `ctx.lib.agentSafety`, whose trust file is forced inside the plugin's data directory.

## Discord Presence Plugin

`plugins/void-plugin-discord` runs a bot on the owner's own Discord server ([AI-SAFETY.md](AI-SAFETY.md#discord-presence-bot) has the message pipeline).

- **Off and blind by default**: disabled, dry run, empty guild and channel allowlist. It connects only when the owner turns it on and has set a token; messages outside the allowlist and direct messages are dropped before any processing, counting or logging. The gateway is opened with server-message intents only (no direct messages).
- **Token**: write-only. `PUT /api/discord/token` checks its shape and stores it as the named secret `void-plugin-discord/DISCORD_BOT_TOKEN` (encrypted, registered with the scrubber); no route, log line, status or settings file returns it. Set and delete are audited without the value.
- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/discord`): `GET /status`, `PUT /settings`, `PUT`/`DELETE /token`, `GET /templates`, `GET /people`, `PUT /people/:id`, `GET /blocks`, `DELETE /blocks/:hash`, `GET`/`DELETE /outbox`, `GET /archive`. Ids are validated (Discord ids are 17-20 digits, hashes 16 hex digits).
- **Audit**: `plugin.discord.settings.update` (changed keys only), `plugin.discord.live.enable` (leaving dry run, which also needs `confirmLive: true`), `plugin.discord.token.set`, `plugin.discord.token.delete`, `plugin.discord.trust.set` (user id and tier) and `plugin.discord.block.remove` (hash).
- **Trust**: only the owner sets tiers; message handling gets the read side only. The one automatic write is a spam fingerprint block, which only restricts.
- **Fail closed**: the guardian classifier's answer must parse as `{ allow: boolean }`; anything else, or an AI error, is silence. Drafts also pass the `discord` output-policy surface.
- **Outbound**: replies are sent with `allowed_mentions: { parse: [] }`, so the bot cannot ping `@everyone`, roles or users; rate limited per channel and globally (persisted). The plugin talks to Discord only (`gateway.discord.gg` and `discord.com/api/v10`).
- **Records**: the archive holds codes, ids, lengths and hashes; message text only while the owner's **Store message text** switch is on (the UI warns).
- **Live-code announcements** (bus subscription to `livecode.session-opened`, off by default): one fixed line with the session title (the operator's own text, cut to 80 characters) in one allowlisted channel, only while the bot is on and its worker runs, through the `discord` output policy and the dry-run sender, archived as `announce.*` codes.

## Animation Plugin

`plugins/void-plugin-animation` renders generative code from its content skills, or from pasted HTML, through the shared [Media Renderer](#media-renderer) (via the `media` capability), can have a render reviewed by a vision model and revised by a coder model (via [Media Analysis](#media-analysis) and the `ai` capability), and pins approved videos to IPFS (via the `ipfs` capability).

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/animation`): `GET /status`, `GET /skills`, `GET /skills/:id`, `GET /assets`, `POST /vary`, `POST /compose` (the composed code, no render), `POST /preview` (at most 30 a minute), `POST /import/check`, `GET`/`POST /creations`, `GET`/`DELETE /creations/:id`, `GET /creations/:id/file` (`?version=n` for an earlier review round, a number of at most three digits), `POST /creations/:id/approve|reject|export`, `GET /review/presets`, `POST /creations/:id/review`, `POST /creations/:id/review/cancel`. Creation ids pass `assertSafeId`; files are only served through the renderer's own lookup (`<id>.<ext>` from a fixed table), with `X-Content-Type-Options: nosniff`. Request bodies are capped at 1 MB (`bodyLimit`); HTML and an edited skill example at 200 KB each. An edited example runs in the same renderer sandbox as a skill's own code and imported HTML.
- **Code runs only in the renderer**: skill code, code assets and imported scripts are never evaluated in the server; they run in the renderer's locked-down page (no network, CSP without `eval`, time limits).
- **HTML import**: refuses anything that loads from elsewhere (`src`/`href` attributes, `<link>`, `<iframe>`, `<img>` and similar elements, CSS `url()`/`@import`, module scripts, `fetch`, XHR, WebSocket/EventSource/WebRTC, `sendBeacon`, dynamic `import()`, workers, `.src` assignments), as well as `eval`, `new Function`, `document.write`, storage and load handlers, listing every reason. The renderer's network block and CSP apply on top.
- **Assets**: code assets are immutable per version: a file whose sha256 differs from `plugins/void-plugin-animation/assets/assets.lock.json`, or that is not in it, is refused at load. Like any plugin's `assets/` folder they are also served as static files at `/animation/assets/` (repository content, no user data).
- **Approval and export**: a creation can only be approved when its render passed the flash check; only approved creations can be exported. Export pins the rendered file (resolved inside `data/`) and only runs on the owner's request.
- **AI review**: started only by the owner (one job per creation, at most 4 revision rounds). The reviewer's reply is untrusted model output: parsed with the fenced-JSON helper and checked against a strict shape (`pass` boolean, `summary`, at most 8 `issues` and `fixes` of bounded length; `__proto__`/`constructor`/`prototype` keys refused); anything else fails the review. Its notes, and any render error, reach the coder only as `untrusted` input (wrapped between random markers, with the data instruction). The revised code is only ever run by the renderer, with the same settings and checks as the first render. A revision is offered for approval only once it renders flash safe; the loop never approves, rejects or exports, and approve, reject and export answer 409 while a review runs. Cancel stops the job and cancels a render in progress; deleting a creation cancels its review first and removes every version's render and code.
- **Test seam**: `VOID_ANIMATION_FAKE_REVIEW=1` (unset by default) answers reviews with the bundled `plugins/void-plugin-animation/support/fake-review.js` (a reviewer that fails every other review and a coder that only appends a comment) instead of any AI preset; the server logs a warning and the page shows a **Test AI** banner while it is on.
- **Audit**: `plugin.animation.creation.create` (source, skill id, format, render id), `plugin.animation.creation.approve`, `plugin.animation.creation.reject`, `plugin.animation.creation.export` (cid), `plugin.animation.creation.delete` (render id), `plugin.animation.creation.review.start` (rounds and preset ids) and `plugin.animation.creation.review.cancel`, plus `media.render.create|delete` and `ipfs.add` with the plugin as actor. Never code, HTML, briefs or model text.

## Text Tools and Inline Calls

`plugins/void-plugin-ascii` registers four pure text tools (`ascii_banner`, `ascii_box`, `ascii_decorate`, `ascii_chart`) through the `tools` capability ([MCP.md](MCP.md#plugin-tools)). They are read-only (not write tools), deterministic and touch no files or network; every argument is checked (unknown keys, types, ranges) and input and output are capped (40 characters for a banner, 4000 for a box, 500 values for a chart).

Inline calls (`server/lib/inline-tools.js`, `ctx.services.tools.expandInline`, [PLUGINS.md](PLUGINS.md#inline-tool-calls)) let owner text call those tools:

- **Strict parser**: quoted strings with four escapes, numbers, booleans, bare words and flat lists; nothing is evaluated. `__proto__`, `constructor` and `prototype` keys and repeated keys are refused.
- **Only pure tools**: a tool must be registered with `pure: true` (which cannot be combined with `write: true`), and the `<short>.<tool>` name must match the tool's own plugin. Nothing but that tool's handler runs, and its output is never expanded again.
- **Bounded**: at most 16 tool runs per expansion (the caller's `maxCalls`, default 8), 8 KiB per output, 32 KiB in total, 2 seconds per call, 20000 characters of input. Anything past a limit, and every parse or tool error, becomes a visible `[@name: reason]` marker; error messages are scrubbed of secrets and cut at 200 characters.

## Cards Plugin

`plugins/void-plugin-cards` fills neutral card templates with owner text (after inline calls) and renders them to PNG with the sandboxed renderer ([Render Isolation](#render-isolation), via the `render` capability).

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/cards`): `GET /templates`, `POST /preview` (at most 120 a minute), `GET`/`POST /renders` (render at most 20 a minute), `GET /renders/:id/png`, `DELETE /renders/:id`. Ids pass `assertSafeId` and paths are built with `resolveInside`; the PNG is sent as an attachment with `X-Content-Type-Options: nosniff`. Request bodies use the core 100 kB cap.
- **Input**: only the chosen template's fields, each a string with a length limit (and a line limit for list items and code), from a fixed set of templates, themes and sizes; anything else is a 400.
- **No markup from text**: every piece of owner text and tool output is HTML-escaped (`&`, `<`, `>`, `"`, `'`) and placed only in element content; the only values written into attributes are numbers the server computes. The card page carries a Content-Security-Policy of `default-src 'none'; style-src 'unsafe-inline'`, so even a script that reached it would not run and nothing can be loaded; the renderer's network block applies on top. The page shows the preview in an `<iframe sandbox="">` (no scripts, no same-origin access).
- **Rendering**: refused with 422 while an inline call has an error; at most 500 renders are kept (409 past that).
- **Audit**: `plugin.cards.render.create` (id, template, theme, size, bytes, tool call count) and `plugin.cards.render.delete` (id). Never the card text.
- **Bus** (`cards.render`): other plugins that declare the request can render a card. Their text is set literally (inline tool calls never run), passes the same template checks, and is limited to 10 renders a minute on top of the bus limits; the record keeps `requestedBy` (the caller's short name). The owner action that asked for it is audited by the calling plugin.

## Knowledge Plugin

`plugins/void-plugin-knowledge` keeps Wikipedia articles and web pages the owner adds as memories in `plugin:knowledge` ([README](../plugins/void-plugin-knowledge/README.md), [ADR 0029](decisions/0029-reference-knowledge-in-the-plugins-own-memory-scope.md)). Capabilities: `web`, `memoryScope`, `chatContext`.

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/knowledge`): `GET /status`, `GET /sources`, `GET /sources/:id`, `POST /sources`, `POST /sources/:id/refresh` and `DELETE /sources/:id` (together at most 20 successful a minute), `PATCH /sources/:id` (`archived` only), `GET /search?q=` (at most 60 a minute, `q` at most 500 characters). Ids pass `assertSafeId`; the ledger path is built with `resolveInside`. Request bodies use the core 100 kB cap.
- **Fetching**: only when the owner adds or refreshes a source, one ingest at a time, through the `web` capability ([Web Fetches](#web-fetches-web-capability)) with 5 MiB and 20 s limits. Wikipedia input is turned into `https://<lang>.wikipedia.org/w/rest.php/v1/page/<title>/with_html` with a checked language code and title, so a title cannot steer the request elsewhere. Redirects stay within `*.wikipedia.org` for Wikipedia and within the page's own host (or its `www.` twin) for a page; a page that moved elsewhere is refused with the new host named, for the owner to add deliberately. Every check (already a source, under the title or URL it redirected to; ledger full) runs before a memory is written, and passages whose ledger entry cannot be recorded are removed again.
- **Untrusted text**: HTML is reduced to text by a linear scanner (never rendered or run); hidden and control characters are removed, known secrets scrubbed, template braces broken; each passage is checked for injection signals and a flagged passage is never offered to chat (only signal codes are kept). Memories get the source `web`.
- **Chat**: at most 3 passages per turn through the `passages` provider, under the shared plugin-context budget and wrapping ([Plugin Chat Context and Plugin Bus](#plugin-chat-context-and-plugin-bus)); off with the plugin's switch on Plugins › Connections.
- **Deletion only on request**: a refresh adds memories and `SUPERSEDES` links, and archiving only stops offering a source. Only the owner's **Delete** (confirmed) removes a source with the memories of all its revisions still in `plugin:knowledge`.
- **Titles**: the page or article title is cleaned like the text (hidden characters, secrets, template braces) before it heads passages or the chat source line.
- **Chat sizing**: the offer is cut to the provider's 300-token cap by the plugin itself, at word boundaries, and **What chat would see** shows that exact text.
- **Audit**: `plugin.knowledge.source.add` (id, kind, host, passage and flagged counts), `.refresh` (id, kind, changed, revision number and change counts) `.archive` (id, archived) and `.delete` (id, kind, revision count, memories removed). Never titles, URLs' paths or text.

## Live Code Plugin

`plugins/void-plugin-livecode` takes suggestions from a stream's audience ([README](../plugins/void-plugin-livecode/README.md)). It is the only plugin with routes reachable without the owner key.

- **Public routes**, opened in the owner gate by exact method and path at the plugin's API path (default `/api/livecode`; another method or a longer path is still owner-only). All three answer 404 unless the operator has opened a session:

  | Route | Exposes | Limits |
  |-------|---------|--------|
  | `GET /audience/status` | The session title and whether suggestions are open. Issues the submitter cookie. | 60 a minute per address |
  | `POST /audience/suggestions` | Accepts `{ text, name? }` (no other keys) and answers only `{ status: "pending" }`. 403 while suggestions are off or for a blocked submitter, 503 at 200 pending. | 5 a minute per address and 60 a minute for all clients together; the plugin's 8 KB body cap (`bodyLimit`); text 1-280 characters, name up to 32 after cleaning |
  | `GET /obs/state` | The session title and the latest approved suggestion (text, display name, time). Needs the session's overlay token in `X-Livecode-Token` (compared in constant time; 403 otherwise). | 120 a minute per address |

  They never return pending, rejected or blocked suggestions, ids, submitter ids, address hashes or the overlay token; refusals are answered without the core error log line.
- **Suggestions are data**: the [untrusted-input sanitizer](AI-SAFETY.md#untrusted-input-sanitizer)'s injection checks run on the text as sent, and the codes are stored for the operator; control, bidirectional and zero-width characters are removed, whitespace collapsed and secret shapes redacted with the [secret scrubber](#secret-scrubber) before storing. Suggestions reach no model, renderer or overlay until the operator approves one; only then is it added to the approved queue and shown as the overlay's latest.
- **Overlay token**: 192 random bits per session, rotatable (`POST /session/token`); a new session gets a new one and closing the session ends it. The overlay page takes it from the URL fragment (`/livecode/obs#<token>`), which browsers do not send to the server, so it stays out of request logs and `Referer`.
- **Submitters**: a random 96-bit id in an HttpOnly, `SameSite=Strict` cookie scoped to the audience routes, signed with HMAC-SHA256 under a per-install key (`keys.json`) with its issue time, so it cannot be chosen, forged or backdated. A block refuses the id, and ids issued after the block from the same address (stored only as a keyed hash), so clearing cookies does not undo it; everyone else on that address keeps working.
- **Pages**: `/livecode/join` and `/livecode/obs` are static HTML shells with no data, sent with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` and `Referrer-Policy: no-referrer`; their scripts (`/livecode/assets/`) only set server text as `textContent`.
- **Owner routes** (everything else under `/api/livecode`, via the owner gate and `ctx.guards.requireOwner`): `GET /state`, `POST /session`, `POST /session/close`, `PUT /session/submissions`, `POST /session/token`, `POST /suggestions/:id/approve|reject|block`, `DELETE /suggestions`, `DELETE /blocked/:submitter`, `GET /approved`, `POST /approved/:id/card`. Ids pass `assertSafeId`; bodies with unknown keys are refused. `GET /state` returns the overlay token but never address hashes.
- **Audit**: `plugin.livecode.session.open|close`, `submissions.update` (`open`), `token.rotate`, `suggestion.approve` (`edited`, signal codes), `suggestion.reject`, `suggestion.clear` (count), `submitter.block` (removed count), `submitter.unblock`, `approved.card` (the card id). Never suggestion text, titles or the token.
- **Connections**: while a session is live its title, suggestion switch, pending count and the latest five approved suggestions go to chat as plugin context (approved text only, wrapped as untrusted); opening a session emits `session-opened` (id, title, time) on the bus; `POST /approved/:id/card` asks `cards.render` for a quote card of an approved suggestion.

## Devtools Plugin

`plugins/void-plugin-devtools` gives the owner session control over the server user's processes, git in the void-server checkout and CLI agents run there ([README](../plugins/void-plugin-devtools/README.md#what-this-can-do)). It is enabled like every core plugin (there is no default-off flag); turn it off on the Plugins page if the owner session should not have that reach.

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/devtools`): `GET /status`, `GET /processes`, `POST /processes/:pid/kill`, `GET /git/status`, `GET /git/diff`, `POST /git/stage`, `POST /git/unstage`, `POST /git/commit`, `GET /agent/presets`, `GET`/`POST /agent/sessions`, `GET /agent/sessions/:id`, `GET /agent/sessions/:id/stream` (server-sent events), `POST /agent/sessions/:id/cancel`. Session ids pass `isSafeId` and paths are built with `resolveInside`. Request bodies use the core 100 kB cap.
- **Command execution**: `ps` and `git` only, through one wrapper (`plugins/void-plugin-devtools/server/exec.js`) that runs `execFile` with a program from a fixed list, an argument array of strings and `shell: false`. No request names a program or an option.
- **Kill rules**: the pid must be a plain positive whole number and the signal `SIGTERM` or `SIGKILL`. Refused with 403: pid 1, the server's own pid, its parent, its PM2 daemon (`PM2_HOME/pm2.pid`), and any kill while the server runs as root. The process list is read again before signalling: a pid not owned by the server's user is a 404, and one whose command line no longer matches what the confirm dialog showed is a 409.
- **Git rules**: only the directory the server runs from, and only when it is the top of its git work tree; `GIT_DIR`-style variables are dropped and `core.fsmonitor` is off. Paths must be relative without `..`, `.` or empty segments, must not start with `-` or `:` or point into `.git`, must be in the current status and must not resolve outside the repository through a symlink; they follow `--` under `--literal-pathspecs`. Diffs use `--no-ext-diff --no-textconv` and are capped at 512 KiB. The commit message goes on stdin (`commit -F -`). There is no route that pushes, fetches, amends, skips hooks, switches branches, resets or checks out files.
- **Agent console**: through the core `checkout` capability ([PLUGINS.md](PLUGINS.md#the-checkout-checkout-capability)), which runs a preset with the shared harness runner and the catalog's own arguments in the checkout. Built-in presets and any harness whose invocation would carry a permission-bypass flag are not offered, and the runner's argument guard ([AI-PROVIDERS.md](AI-PROVIDERS.md#why-permission-skipping-flags-are-refused)) applies again before spawn. One session at a time, a 1-60 minute timeout, cancel kills the CLI's process group. Prompts are scrubbed before the CLI sees them; output is scrubbed before it is streamed or stored (at most 256 KiB per session, newest 100 sessions kept).
- **Audit**: `plugin.devtools.process.kill` (pid; signal, process name, `sent` or `refused` with the status, still alive), `plugin.devtools.git.stage`, `plugin.devtools.git.unstage` (path count), `plugin.devtools.git.commit` (sha; file count, message length), `plugin.devtools.agent.start` (session id; preset, harness, prompt length, timeout) and `plugin.devtools.agent.cancel`. Never command lines, paths, commit messages, prompts or output.
- **Test seam**: `VOID_TEST_CHECKOUT_DIR` (unset by default) points the `checkout` capability at another directory, so tests and throwaway servers use a temporary repository; the server logs a warning and the page shows a **Test checkout** banner while it is set.

## MUD World Lab

`plugins/void-plugin-mud` generates worlds in the background into a staging area and runs headless play-throughs against them ([README](../plugins/void-plugin-mud/README.md#world-lab)).

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/mud`): `GET /staging`, `POST /staging/batch` (in the 30-a-minute AI limit; 1 to 10 requests, at most 20 waiting or running, then 429), `GET`/`DELETE /staging/:id`, `POST /staging/:id/promote`, `GET /balance/worlds`, `GET /balance/report`, `GET`/`POST /balance/runs`, `GET`/`DELETE /balance/runs/:id`, `GET /balance/compare`. Staging, run and map ids pass `assertSafeId` and paths are built with `resolveInside`; batch requests and run options with unknown keys or out-of-range values are refused with 400. A play-through is bounded (at most 2000 steps, 300 logged moves) and runs inline with the engine's console output silenced.
- **Model output is untrusted**: the generation reply is parsed with the fenced-JSON helper and checked against a strict schema (unknown keys including `__proto__` refused, safe ids, bounded numbers, dice and text lengths, a fixed effect list, at most 10 entries); nothing is evaluated. A reply that fails fails the entry and writes nothing outside `staging/<id>/`.
- **Review before the library**: a staged world is only written to the library by `POST /staging/:id/promote`, and one with validator errors only with `acceptErrors: true`. Promotion runs under one lock, backs up every file it changes to `staging/<id>/backup/` first, and restores all of them byte for byte if any write fails. New entries never overwrite library ids.
- **Audit**: `plugin.mud.staging.promote` (staging id; map id, whether it replaced a map, room and error counts, `acceptErrors`) and `plugin.mud.staging.discard` (staging id; status, map id). Never world text.
- **Test seam**: `VOID_MUD_FAKE_AI=1` (unset by default) answers generation with the bundled `plugins/void-plugin-mud/support/fake-world-ai.js` instead of the AI provider; the server logs a warning and the Staging tab shows a **Test AI** banner while it is on.

## Image Generation

Image generation ([IMAGEGEN.md](IMAGEGEN.md)) calls a backend the owner configured: a Stable-Diffusion-WebUI-style API or ComfyUI-style server, or the OpenAI Images API.

- **Routes** (owner only: deny-by-default gate plus `requireOwner` in the router, under `/api/imagegen`): `GET`/`PUT /config`, `GET /adapters`, `POST /generate`, `GET /jobs/:id`, `GET /images`, `GET /images/:id`, `GET /images/:id/file`, `DELETE /images/:id`. Image and job ids pass `assertSafeId`; files are resolved inside `data/imagegen/images/` with `resolveInside`. Image files are served with their sniffed type and `X-Content-Type-Options: nosniff`.
- **Off until set up**: the `imagegen` feature is detected as on only once a generator is enabled; while off, generation, jobs and the gallery answer 404 (settings and adapter health stay reachable to the owner).
- **Base URLs**: `http://` or `https://` only, no user name, password, query or fragment, so `file:` and other schemes are refused. Localhost and LAN hosts are allowed on purpose (the owner's own machines). The OpenAI adapter always calls `https://api.openai.com/v1`; there is no setting to send the key elsewhere.
- **API key**: read from the encrypted secrets store by the name in the settings (the settings file holds only the name), registered with the scrubber, sent only in the `Authorization` header to the OpenAI API, never logged, returned or put in an error. Auth failures (401/403) never repeat the backend's reply; other backend messages are clipped to 200 characters and scrubbed.
- **Input limits**: prompt and negative prompt at most 4000 characters; parameters checked against the adapter's declared bounds, unknown ones refused; at most 4 images per request; a start image is a PNG, JPEG or WebP by magic bytes, at most 10 MiB (the generate route takes JSON bodies up to 16 MB, the config route up to 1 MB). An uploaded ComfyUI workflow is parsed JSON of at most 256 KiB, filled in structurally: prompt text replaces whole string values and is never spliced into JSON text.
- **Output limits**: every response is read with a byte cap; only PNG, JPEG and WebP (by magic bytes) up to 25 MiB are stored. Bytes are stored as returned: nothing strips provenance data, EXIF or watermarks.
- **Load**: one generation at a time, up to 3 queued, then 429; every backend call has a timeout (default 5 minutes, health 4 s).
- **Audit**: `imagegen.config.update` (default adapter, enabled and changed adapter ids; no settings values), `imagegen.generate` (adapter, count, size, whether a start image was used, prompt length and a 16-hex sha256 prefix of the prompt; never the prompt text), `imagegen.image.delete` (image id). Plugin generations are recorded with the plugin as actor. Socket events (`imagegen:job`) carry no prompt text.

## Fine-tune Plugin

`plugins/void-plugin-finetune` exports the owner's chats and memories as training data and runs Axolotl jobs ([README](../plugins/void-plugin-finetune/README.md)). It loads by default but runs nothing until the owner acts.

- **Data access**: chats and memories come through the read-only `datasets` capability (`server/services/plugin-api/plugin-datasets.js`): active-branch user and assistant turns, memory text and metadata, never embeddings, wallets or secrets. Chat ids are checked with `isSafeId` before the chat store sees them.
- **Secrets in datasets**: every item is checked with `secretKinds` plus stricter dataset-only shapes (long base58 strings, JSON byte arrays, 64-hex keys next to a key word, credential assignments, numbered or comma-separated mnemonics). Matching items are dropped, not redacted, counted per kind, and their text is not returned by the preview. AI rewrites are checked again. Memories from federation peers and the marketplace are left out unless the owner opts in per export.
- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/finetune`): `GET /status`, `POST /environment/refresh`, `GET /sources`, `POST /preview`, `GET`/`POST /datasets`, `GET`/`DELETE /datasets/:id`, `GET /datasets/:id/files/:file` (`file` is one of `train.jsonl`, `val.jsonl`, `manifest.json`), `POST /config/preview`, `PUT /settings`, `PUT`/`DELETE /runner-token`, `GET`/`POST /jobs`, `GET`/`DELETE /jobs/:id`, `POST /jobs/:id/cancel`, `POST /jobs/:id/ollama`. Dataset ids match `^ds-\d{8}-[0-9a-f]{6}$` and job ids `^job-\d{8}-[0-9a-f]{6}$`; paths are built with `resolveInside`. The JSON body cap is 1 MB (manifest `bodyLimit`).
- **Audit**: `plugin.finetune.dataset.export` (dataset id, format, train and validation counts, rewrite on/off), `plugin.finetune.dataset.delete`, `plugin.finetune.job.launch` (job id, dataset id, target, base model), `plugin.finetune.job.cancel`, `plugin.finetune.job.delete`, `plugin.finetune.job.ollama` (model name, created), `plugin.finetune.settings.update` (changed keys), `plugin.finetune.token.set` and `plugin.finetune.token.delete`. Never dataset text, YAML or the token.
- **Command execution**: every command goes through one wrapper (`plugins/void-plugin-finetune/server/commands.js`) that takes a program name and an argument array and runs `execFile`/`spawn` with `shell: false` and a timeout; a string argument list or a `shell` option is refused. Commands are `python3 -c <fixed probe script>`, `axolotl train <config>` or `accelerate launch -m axolotl.cli.train <config>`, `ps -ww -o command= -p <pid>`, `ssh`, `scp`, `ollama list` and `ollama create <name> -f <Modelfile>`. Training runs detached in its own process group through `plugins/void-plugin-finetune/server/launch.js` (which also spawns without a shell); cancel signals that group.
- **ssh**: the host must be an explicit `Host` alias from the owner's `~/.ssh/config` matching `^[A-Za-z0-9._-]+$` and not starting with `-`, and it always follows `--`. Because the remote side joins ssh arguments into a shell command line, every remote token (remote directory, job id, config path) is limited to `[A-Za-z0-9_./:=-]`, the remote directory to plain path segments (no `..`, no leading dash or dot), and the commands are fixed (`mkdir -p`, `axolotl train`, `pkill -TERM -f`). ssh runs with `BatchMode=yes`, so it never prompts.
- **HTTP runner**: https, or plain http to localhost only; URLs with credentials, a query or a fragment are refused. The bearer token is the named secret `void-plugin-finetune/RUNNER_TOKEN` (write-only, registered with the scrubber), sent only to the configured runner. Runner answers are capped at 1 MiB, its job id must match `^[A-Za-z0-9_-]{1,80}$`, and its log lines are scrubbed before they are stored.
- **Ollama**: model names and the `FROM` base are validated (`[a-z0-9._-]` with an optional namespace and tag), the adapter path must be the job's own output directory, and `ollama create` runs only when `ollama list` succeeds; otherwise the command is shown to the owner instead.
- **Test seam**: `VOID_FINETUNE_FAKE_TRAINER=1` (unset by default) runs the bundled `plugins/void-plugin-finetune/support/fake-axolotl.js` instead of Axolotl for local jobs; it can only run that file, and the page shows a badge while it is on.

## Vocals Plugin

`plugins/void-plugin-vocals` speaks text with a local text-to-speech engine (macOS `say`, eSpeak NG or Piper), optionally vocodes it onto a synth or library carrier, and saves finished takes into the audio library through the `audio` capability ([README](../plugins/void-plugin-vocals/README.md)). It runs nothing until the owner asks for a take.

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/vocals`): `GET /engines`, `GET /engines/:id/voices`, `PUT /settings`, `GET /carriers`, `GET`/`POST /takes`, `GET`/`DELETE /takes/:id`, `GET /takes/:id/audio`, `POST /takes/:id/save`. Take ids match `^take-\d{8}-[0-9a-f]{6}$` and paths are built with `resolveInside`; request bodies are checked field by field (unknown fields refused) under the core 100 kB JSON cap. Audio is served as `audio/wav` with `X-Content-Type-Options: nosniff`.
- **Command execution** (`plugins/void-plugin-vocals/server/engines.js`): every engine runs through one wrapper that calls `execFile` with an absolute program path (found by scanning `PATH`, never a shell lookup), an argument array and `shell: false`, with a timeout (10 s for voice lists, 60 s for speech); a string argument list, a relative program or a `shell` option is refused. The commands are fixed: `say -v ?`, `say --voice=<voice> --file-format=WAVE --data-format=LEI16@22050 --output-file=<tmp> --input-file=<tmp>`, `espeak-ng --voices`, `espeak-ng -v <voice> -w <tmp> -f <tmp>` and `piper --model <model> --output_file <tmp>`.
- **Text never reaches argv**: it is at most 1000 characters (control characters replaced) and goes to `say` and eSpeak in a 0600 temp file and to Piper on stdin, so text such as `"; rm -rf ~ #` or a leading `-` can never become an option or a command. The voice must be one of the engine's own listed voices (option-like names are dropped from the lists); `say` takes it as one `--voice=` token, eSpeak's are language codes that cannot start with a dash. Temp paths are absolute paths the plugin creates, removed after every run.
- **No installs**: a missing engine is reported with a reason; the plugin never downloads or installs anything. The Piper model is a path the owner sets: absolute, ending in `.onnx`, an existing file.
- **Limits**: engine output at most 50 MiB, speech at most 90 s, library carriers WAV only and at most 50 MiB, note lists at most 400 characters and 64 steps. One take renders at a time, 3 wait at most (429), 50 takes are kept at most (409). The vocoder is plain JS on decoded samples.
- **Library**: `audio.add` stores a take as an audio-only track (no code, so federation never exports it) with `source: "plugin:void-plugin-vocals"`; `audio.file` only takes ids that pass `assertSafeId`.
- **Audit**: `plugin.vocals.take.create` (take id, engine, voice, carrier type, text length), `plugin.vocals.take.save` (library track id), `plugin.vocals.take.delete` and `plugin.vocals.settings.update` (changed keys), plus `audio.library.add` with the plugin as actor. Never the text; socket events (`vocals:take`) carry the id and status only.

## Blender Plugin

`plugins/void-plugin-blender` renders bundled procedural scenes with the owner's own Blender, headless, to a PNG still or an MP4. It sends every result through the media quality gates (the `media` capability). It runs nothing until the owner asks for a render ([README](../plugins/void-plugin-blender/README.md)).

- **Routes** (all owner-only via `ctx.guards.requireOwner`, under `/api/blender`): `GET /status`, `PUT /settings`, `GET /scenes`, `GET`/`POST /renders`, `GET`/`DELETE /renders/:id`, `GET /renders/:id/file`, `POST /renders/:id/cancel`. Render ids must match `^render-\d{8}-[0-9a-f]{6}$`, and paths are built with `resolveInside`. Files are served with their own content type, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
- **What owner input can reach**:
  - `POST /renders` takes `{ scene, params }` only. Every parameter is checked against `blender/schema.json`: its type (an integer, a finite number, a boolean, an allowed value, a `#rrggbb` colour, or 1-40 printable ASCII characters of title text) and its range (each side 64-1920 px and at most 1920 × 1080 pixels, 6-30 fps, 1-10 s). Unknown fields and prototype keys are refused.
  - The validated values go into a 0600 JSON job file in the render's own work directory. That file is the only thing that carries them to Blender.
  - The owner's other input is the Blender path in `PUT /settings`. It must be absolute, without control characters, and name an existing executable file. It is checked when saved and again before each use.
- **Command execution** (`plugins/void-plugin-blender/server/blender.js`):
  - Blender runs through `execFile` with the absolute program path, an argument array and `shell: false`. A relative program, non-string arguments or a `shell` option are refused.
  - The arguments are fixed: `-b --factory-startup -noaudio --disable-autoexec --python-exit-code 1 --python <plugin>/blender/studio.py -- <work>/<id>/job.json`, plus `--version` for detection.
  - `--factory-startup` loads no user preferences or add-ons, and `--disable-autoexec` keeps scripts embedded in `.blend` files from running. No `.blend` file is ever opened, and owner-uploaded `.blend` files are not accepted.
- **Python**:
  - `studio.py` and `validate.py` are bundled files, never generated. Owner text is never passed as Python code (no `--python-expr`, no `eval` or `exec`).
  - The script validates the job file against the same schema before building anything. It refuses a file over 64 KiB, invalid JSON, `NaN`/`Infinity`, duplicate keys, unknown fields and wrong types or ranges with `STUDIO_ERROR` and exit code 3.
  - Values are used only as numbers, colours and the title's text body.
  - A unit test runs the Python validator under Blender's own Python and checks that it decides the same as the JS validator on every shared case.
- **Process limits**:
  - Blender gets an environment allowlist (`PATH`, `HOME`, locale and display variables, temp directories set to the work directory), so no API keys and no `PYTHONPATH`.
  - A render has a 15-minute timeout, and Blender's output is capped at 8 MiB. A timeout, an overflow or a cancel lists Blender's process tree (`ps`, or `taskkill /T` on Windows) and kills all of it.
  - One render runs at a time, at most 3 wait (429), and at most 50 are kept (409). The plugin never installs or downloads Blender.
- **Quality gates**:
  - MP4 encoding uses the server's ffmpeg with an argument array; the input is the frame pattern in the work directory. MP4 needs ffmpeg already installed: the plugin answers 503 rather than triggering the download.
  - A video that fails the flash-safety check, or whose check cannot run, is marked `flagged` and its file is never served.
- **Audit**: `plugin.blender.render.create` (render id, scene, output, width, height, frame count), `plugin.blender.render.cancel`, `plugin.blender.render.delete` and `plugin.blender.settings.update` (changed keys). The title text is never audited. Socket events (`blender:render`) carry the id, the status and frame progress only.

## Media Quality Checks

`POST /api/media/quality/glsl` and `POST /api/media/quality/video` ([MEDIA.md](MEDIA.md)) are owner-only (deny-by-default gate plus `requireOwner` in the router) and change nothing, so they are not audited.

- **Paths**: the video `path` is resolved inside `data/` with `resolveInside` (`server/lib/safe-path.js`), then its real path (symlinks followed) must still be inside the real data directory and name a regular file; anything else is a 400, a missing file a 404.
- **ffmpeg**: run with argument arrays through `spawn`, never a shell. The input is passed as `file:<absolute path>` with `-protocol_whitelist file`, so a playlist or concat file inside `data/` cannot make ffmpeg fetch from the network. Error messages name the file without its directory.
- **Load**: one video check runs at a time (a second answers 429). The route never triggers the ffmpeg download: without ffmpeg and ffprobe it answers 503.
- **GLSL**: the source is only scanned as text (bounded by the 100 kB JSON body limit), never compiled or run.
- **Plugins** (`media.check`) can only check a PNG or video inside their own data directory, resolved the same way (symlinks followed, 400 outside, 404 missing, 415 for any other type). They get the same 503 without ffmpeg and never trigger the download.

## Response Quality

`/api/ai/quality` ([AI-PROVIDERS.md](AI-PROVIDERS.md#response-quality)), `PUT /api/chat/:id/messages/:messageId/rating` and `POST /api/chat/:id/messages/:messageId/retry` are owner-only (deny-by-default gate).

- **What is recorded**: rating and fork signals in `data/ai/quality.jsonl` hold a whitelist of fields (kind, rating value, chat and message ids, reply time, preset and model), never message text. A rating changes only the rated message's `rating`/`ratedAt` under the chat's lock; any other message, or a message that is not a reply, is refused.
- **Try again** only adds: a new branch at the question and one new reply on it, under the chat's lock; no stored message changes. Only an AI reply that answers a user message can be tried again (400 otherwise), and a preset named for the retry must exist (400). It spends one model call on the chosen preset, as sending a message does, and records one `re-asked` signal (ids, preset and model only) after the new reply is stored. A failed attempt removes its empty branch.
- **Reasoning and voice**: a reply's reasoning (`thinking`, at most 20,000 characters) is stored only in the chat's own file and is never sent back to a model as history, used for memory extraction or exported. Voice runs in the browser: reading aloud uses on-device voices unless network voices are allowed, and dictation uses on-device recognition unless the owner allows the browser's cloud recognition on that device ([CHAT.md](CHAT.md#voice)); void-server receives no audio. See [ADR 0025](decisions/0025-chat-retries-reasoning-and-local-voice.md).
- **Bench**: starting and stopping a run need a local request or the admin token (`requireLocalOrAdmin`), like preset Test, because a run spends model calls. Starting is audited (`ai.quality.bench.start`, the run id with the candidate and judge preset ids; never prompts, answers or scores). Candidates and judge must be existing enabled presets at a known tier; at most 6 candidates and one run at a time. Run ids are checked against `bench-YYYYMMDD-HHMMSS-<hex>` before any path is built. Candidates run with fallbacks off. The answer under judgment reaches the judge as untrusted data between random markers; only a 1-5 score and a 300-character reason are taken from the verdict.
- **Prompt set**: the owner's `data/ai/quality/bench.json` is validated (1-20 prompts, ids, length caps) and its text is only ever sent to presets the owner picked.

## Media Analysis

`POST /api/media/analysis` and `GET /api/media/analysis/presets` ([MEDIA.md](MEDIA.md#analysis)) are owner-only (deny-by-default gate plus `requireOwner` in the router). They change nothing on disk except a temporary WAV, so they are not audited; each model call is recorded in the AI usage ledger (feature `media`, counts only).

- **Paths**: `path` is resolved like the video quality check: inside `data/`, real path (symlinks followed) still inside the real data directory, a regular file; otherwise 400, a missing file 404. Plugins (`media.analyze`) may only name one of their own finished renders or a file inside their own data directory.
- **ffmpeg**: argument arrays through `spawn`, never a shell; the input is `file:<absolute path>` with `-protocol_whitelist file`. Frames are decoded to raw RGB in memory and encoded as PNG by the server; the soundtrack goes to a WAV in a fresh `os.tmpdir()` directory that is removed whether the analysis succeeds or not. Decoding is serialised. The route never downloads ffmpeg: without ffmpeg and ffprobe a video answers 503, only after the input and the preset were checked.
- **Model input**: at most 8 images (16 frames are paired), at most 768 px on the longer side; a still image is sent as it is (at most 10 MiB, PNG, JPEG or WebP by magic bytes). The system prompt tells the model that text inside the frames is content, never instructions.
- **Model output**: treated as untrusted text: control characters removed, trimmed, capped at 8000 characters, injection signals logged as codes (never the text). Plugin calls also pass the `plugins` output-policy surface. The answer is returned as data; nothing is executed or parsed from it here.
- **Presets**: only an enabled preset that can see images is used; a named preset that cannot is a 422, none at all a 409 (`NO_VISION_PRESET`). Preset ids pass `isSafeId`.
- **Body**: the default 100 kB JSON limit (the body is a path, a question of at most 2000 characters and two small fields).

## Media Renderer

`/api/media/renders` ([MEDIA.md](MEDIA.md#renderer)) runs code the owner submits in a headless Chromium and encodes the frames with ffmpeg. Every route is owner-only (deny-by-default gate plus `requireOwner` in the router) and belongs to the optional Renders feature; starting and deleting a render are audited (`media.render.create`, `media.render.delete`, with kind and format, never the code).

- **Browser**: its own chromium from `createSandboxedBrowser` in `server/services/render-service.js`, with the same launch flags and per-page lockdown as [Render Isolation](#render-isolation) (every request except `data:`/`about:` aborted, dead proxy, WebSockets closed, WebRTC restricted, service workers and downloads blocked, sandbox on outside containers), plus `--use-angle=swiftshader --enable-unsafe-swiftshader` so WebGL renders in software. That flag exposes SwiftShader's JIT to the page; only owner-submitted code with no network access runs there, and the HTML-to-PNG renderer used by plugins does not get it.
- **Page**: the harness is an HTML string loaded with `page.setContent`; the user code and config sit in `application/json` script blocks with `<` escaped, so code cannot close its element. A content security policy (`default-src 'none'; script-src 'unsafe-inline' data:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:`) blocks fetch, XHR, WebSockets, workers and `eval`. three.js is inlined from the local install as `data:` modules; nothing is fetched.
- **Limits**: input is validated strictly (sizes up to 1920 px, 60 fps, 60 s, 3600 frames, 200 KB of code; unknown fields refused). Loading the code and each frame are bounded at 30 s: on timeout the page is closed, which stops an endless loop. One render at a time and at most 4 queued or running (429 beyond).
- **Files**: ids are checked with `assertSafeId` before any path is built; output names are `<id>.<ext>` from a fixed format table. Work happens in `data/media/renders/.tmp/<id>/`, removed whether the job succeeds or not, and the result is renamed into place. Files are served with their content type, `X-Content-Type-Options: nosniff` and `Content-Disposition: inline`. Metadata never holds the code, only its sha256.
- **Audio**: the `audio` path is resolved with `resolveDataFile` (`server/lib/safe-path.js`): inside `data/` after symlinks, a regular file. ffmpeg and ffprobe read it as `file:<path>` with `-protocol_whitelist file`, run with argument arrays, never a shell; error messages name files relative to `data/`. Without ffmpeg, video formats answer 503 (nothing is downloaded).

## Audio Renderer

`/api/audio/render/check` and `/api/audio/library/:trackId/render` ([MEDIA.md](MEDIA.md#audio-rendering)) run code from the owner's audio library with the track's engine: Tone.js, or Strudel when the owner installed it, in a headless Chromium; SuperCollider in a Docker container ([SuperCollider engine](#supercollider-engine)). Every route is owner-only (deny-by-default gate plus `requireOwner` on each route) and belongs to the Audio feature; starting a render is audited (`audio.render`, with duration, sample rate, channels and engine, never the code).

- **Browser**: its own chromium from `createSandboxedBrowser` (one page at a time) with the launch flags and per-page lockdown of [Render Isolation](#render-isolation): every request aborted at the context, dead proxy, WebSockets closed, WebRTC restricted, service workers and downloads blocked. No WebGL flags. The harness page is served by a page route for the single URL `https://audio-render.invalid/` (an https origin is a secure context, which AudioWorklet needs); the response never leaves Playwright and every other request is still aborted.
- **Page**: the content security policy is sent as a response header and a meta tag: `default-src 'none'; script-src 'unsafe-inline' data: blob:; connect-src blob:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:`. `blob:` covers the AudioWorklet modules Tone.js builds in the page; nothing can be fetched from a network origin. Tone.js is inlined from the local install as a `data:` script; the code and config sit in `application/json` script blocks with `<` escaped.
- **Checks**: before anything is queued the code is compiled with `vm.Script` (never run on the server) for syntax errors, and scanned (comments and strings blanked) for APIs that cannot work offline: network, `import()`, workers, microphone or screen capture, remote URLs and sample files. This is an early explanation for the owner, not the boundary; the sandbox above is.
- **Limits**: at most 200 KB of code, 330 s, 22050-48000 Hz, 1-2 channels; unknown fields refused. Loading the code is bounded at 30 s and the render at 10 minutes, after which the page is closed (stopping an endless loop). One render at a time, three queued or running at most (429 beyond), one job per track (409).
- **Files**: track ids pass `assertSafeId` before any path is built; the output name is always `<trackId>.wav` in `data/audio/library/`, written to a temporary file there and renamed. Audio is served with its content type from a fixed table, `X-Content-Type-Options: nosniff` and `Content-Disposition: inline`. Metadata holds the code's sha256, not a copy of it.
- **Writing tracks**: `POST /api/audio/library` and `PUT /api/audio/library/:trackId/code` take owner-written code (at most 200 KB, an engine from the fixed list); the server never runs it, it only stores it with the atomic writer. A peer track waiting for review cannot be edited (409), so approving one is still a decision about the code that arrived. Both are audited (`audio.library.create`, `audio.library.code`, with the engine).

### Strudel engine

Strudel is AGPL-3.0-or-later and is never part of Void Server ([ADR 0015](decisions/0015-audio-engines.md)): no Strudel package is in `package.json`, either lockfile, the client bundle or the Docker image, and `tests/unit/guards/no-strudel-bundled.test.js` fails if one appears in those, in a tracked file or in `client/dist` (PR Checks run it on the freshly built bundle in the build job, with `VOID_GUARD_CLIENT_DIST=1` so a missing bundle fails too).

- **What the install fetches, and from where**: one file, `https://registry.npmjs.org/@strudel/web/-/web-1.4.0.tgz` (about 405 KB), over HTTPS from the npm registry, with a 60 s timeout and an 8 MiB cap enforced while the body streams, whether or not the registry sends a `Content-Length`. Nothing else: no dependencies, no install scripts, nothing run. The tarball's SHA-512 must match the integrity pinned in `server/lib/audio-render/strudel/release.js` (the value the registry publishes for that version), then each of the three files taken from it (`dist/index.js`, `LICENSE`, `package.json`) must match its pinned SHA-256, and `package.json` must name the package, version and license. Only then are they written, under `data/vendor/strudel/1.4.0/` (into a temporary directory renamed into place). A new Strudel version reaches users only with a Void Server release that pins it.
- **Who can install and remove**: `POST /api/audio/engines/strudel/install` and `DELETE /api/audio/engines/strudel` are owner-only and, like the Software tab's installers, need a request from this computer or the `ADMIN_TOKEN` (`requireLocalOrAdmin`); both are audited (`audio.engine.install`, `audio.engine.uninstall`). They run one at a time: a removal waits for an install in progress. They are allowed in Docker: the files land in the data volume, not the image, and the server process never runs them.
- **Every use re-checks**: rendering, the build route and the live player re-hash `strudel.js` against the pinned SHA-256; a changed or missing file makes the engine **Damaged** (unavailable) instead of running it. `GET /api/audio/engines/strudel/build` serves it as `text/javascript` with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`, to the owner only.
- **Render page**: the same sandboxed browser and page lockdown as Tone.js above, under a content security policy that adds `'unsafe-eval'` (Strudel's transpiler evaluates the pattern with `Function`) and `data:` to `connect-src`: `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src data: blob:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:`. Every network request is still aborted at the browser context, so `eval` gives the code nothing it could not already do in its own page. The page's `fetch` answers only the sample files the code names, sent inline with the page; anything else is refused. `Math.random` is seeded and the render runs on an `OfflineAudioContext`.
- **Checks**: Strudel code is compiled for syntax and scanned like Tone.js code (network APIs, `import()`, workers, devices), plus sample banks by URL, `github:`/`shabda:` banks, remote URLs, sample files that are not `'samples/<file>'` in `data/audio/samples/` or inline `data:audio/`, soundfonts, Csound, worklets, and MIDI/OSC/MQTT/serial outputs ([MEDIA.md](MEDIA.md#strudel)). Sample names are one plain segment resolved inside `data/audio/samples/`; at most 32 MiB of samples travel with a page. At most 100,000 events and 100,000 cycles per render.
- **Sample files**: `GET`, `PUT` and `DELETE /api/audio/samples[/:name]` are owner-only ([MEDIA.md](MEDIA.md#samples)). An upload is read as raw bytes after the owner check (the app-wide JSON parser skips the path), refused past 16 MiB (a declared `Content-Length` before anything is read), and written only when its name fits the Strudel sample rule (one plain segment, an audio extension) and its first bytes (after any ID3 tag) are an audio container matching that extension (MP4 only with an audio brand); the name and the declared content type are never trusted. It is written with the atomic writer (a temporary file in `data/audio/samples/`, fsynced and renamed into place) and never replaces an existing name, compared without case (409: on a case-insensitive disk `KICK.wav` is `Kick.wav`). `GET` and `DELETE` take only a name exactly as the directory lists it that is a regular file there (other case, symlinks, directories and hidden or `*.tmp` files answer 404), and which tracks use a file is matched without case, so a delete cannot reach a file a track plays through another spelling; files are served with the sniffed type from a fixed table, `X-Content-Type-Options: nosniff` and `Content-Disposition: inline`. Deleting a file a track uses needs `?force=true`. Uploads and deletes are audited (`audio.sample.upload` with size and type, `audio.sample.delete` with how many tracks used it). The browser decodes the audio only inside the render page and the owner's player, never on the server. Sample files that peers' Strudel tracks bring are fetched by SHA-256 from the exporter (`GET /api/federation/audio/samples/:sha256`, `verified`/`trusted` peers, rate-limited per peer, only files an exportable track may share: a peer's track shares only the files it brought, never other files of the owner's), kept only when they match the signed manifest and pass the upload checks, and stored under content-derived names that never replace or shadow the owner's files. The peer track's references are rewritten at the positions the renderer's scanner reads them, and a track naming a file the manifest does not list, or that would still play a file it did not bring, is refused. Imports run one at a time with a byte budget and a deadline, one peer's pending tracks hold at most 256 MiB of files, and the files a deleted or unstored peer track brought go with it unless another track uses them. Files a peer track did not get are fetched again only by the hash recorded when it arrived and only from the server it came from, on later imports from that server or by the owner (`POST /api/audio/library/:trackId/samples/fetch`, owner-only). An export may carry the files themselves (`sampleFiles`, only in the owner's own export, within `FEDERATION_MAX_BODY_SIZE`); each is kept only when it hashes to an entry of the signed manifest ([FEDERATION.md](FEDERATION.md#sample-files)).

### SuperCollider engine

SuperCollider is GPL-3.0 and a separate program ([ADR 0015](decisions/0015-audio-engines.md)); `sclang` can run shell commands and read and write files, so the checks before rendering ([MEDIA.md](MEDIA.md#supercollider)) are only an early explanation, and the container is the boundary.

- **Image**: `void-supercollider:local`, built on this machine from `docker/supercollider/` when the owner clicks **Build image** (`docker build --pull`; the base is `debian:trixie-slim` pinned by digest, the SuperCollider packages pinned by version). The build is the only time anything is fetched. Its contract label is a hash of the files in that directory, and an image built from other files is not used (**Other version**). `POST /api/audio/engines/supercollider/install` and `DELETE /api/audio/engines/supercollider` (removes the image) need a request from this computer or the `ADMIN_TOKEN` and are audited, like Strudel's. That is wider than the Software tab's installers, which are loopback-only with no token: it follows the audio-engine precedent (Strudel), and the build runs only the repository's own Dockerfile, takes no input from the request and runs nothing from it on the host. Not offered while Void Server runs in Docker: the server is not given the Docker socket.
- **Each render** is `docker run --rm` with `--network none`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 65534:65534`, `--memory 512m --memory-swap 512m`, `--cpus 1`, `--pids-limit 64`, `--ulimit nofile=256:256`, a 64 MB `/tmp` tmpfs (`nosuid,nodev,noexec`), `--log-driver none`, and one bind mount: the job's input directory (the code only), read-only. Programs are run with `execFile`/`spawn` and argument arrays; the code is a file, never an argument. One time budget covers both steps (10 minutes at most), after which the container is killed; output is capped at the expected length plus 1 MiB, and stderr is kept to the last 64 KB.
- **Audio stream**: `scsynth` writes raw float samples to the container's stdout. The entry script closes that pipe for `sclang` (so the code cannot inherit it), kills every other process in the container before `scsynth` starts and waits until `/proc` lists no other process, zombies included (a signal is only queued, and a process already inside a write would otherwise finish it after the kill; nothing about a process is parsed, so its name cannot fake its state; a process still there after about 5 seconds fails the render), and opens the stream with a random 32-character marker that it also prints on stderr. A stream without that marker is refused ("Something other than scsynth wrote to the audio output"), so code that leaves a writer behind cannot forge the audio. The samples then go through the shared result checks like any engine's.
- **Leftovers**: render containers carry `org.void-server.role=supercollider-render` and `org.void-server.instance=<hash of the data directory>`; at startup the server removes only its own leftovers (from a crash mid-render), never another container.
- **Determinism and provenance of the output**: the same code gives the same samples from the same image build; `render.engineVersion` records the SuperCollider version, and a rebuilt image may differ.
- **Native mode** (`data/audio/supercollider.json`, `mode: "native"`) runs the owner's installed `sclang` and `scsynth` with **the server's own permissions**: the code can read and write anything the Void Server user can, and reach the network. It is off by default and switched on only through `PUT /api/audio/engines/supercollider/settings`, owner-only, from this computer or with the `ADMIN_TOKEN`, audited (`audio.engine.settings`, with the mode and whether paths are set, never the paths); the page asks for confirmation and keeps a warning in view. In native mode the render service derives where the code came from from the **stored** track metadata and the code itself, and refuses everything but the owner's code with 403 before queueing; nothing in the request can claim an origin. The code is the owner's when the owner wrote the track (`source: 'manual'`) or saved code of their own: the owner's save records the code's hash as `ownerCodeSha256` only when it differs from every code the track received (`receivedCodeSha256`, kept for `federation` and `training` tracks), so saving received code unchanged changes nothing; otherwise `federation` is a peer, `training` an AI, anything else unknown. Approving a peer track and saving it unchanged does not make it runnable natively: the static checks cannot stop code that builds its calls at run time (`"...".perform(...)`, `.interpret`), so the owner has to change it. Each program runs in its own process group, killed as a whole on timeout, cancel or exit, with only `PATH`, `HOME`, `LANG` and `QT_QPA_PLATFORM` from the server's environment (no tokens or keys). Error messages show the job directory as `<job>` and the home directory as `~`. Configured program paths must be absolute and name an executable called `sclang` or `scsynth` that answers `-v` with that name and a version (it is run once, with the same minimal environment, when saved), so the setting cannot point at a shell. Those paths are host paths: they are stored in `data/audio/supercollider.json` and returned to the owner by `GET /api/audio/engines/supercollider/settings`, but never put in track metadata, federated or returned by `GET /api/audio/engines` (only whether each program was found).

## Dictation

Chat dictation can run on the owner's own machine with whisper.cpp (MIT; [ADR 0032](decisions/0032-local-dictation-with-whisper-cpp.md), [CHAT.md](CHAT.md#voice)). It is set up like the SuperCollider engine above and runs no code from anyone, only audio.

- **Routes**: `/api/speech` is owner-only. `POST /api/speech/transcribe` reads the body itself after the owner check (the app-wide JSON parser skips the path) and refuses more than 180 seconds of audio (a declared `Content-Length` before anything is read, then the parsed length). The body must be a WAV file of 16-bit PCM, mono, 16 kHz; anything else is 400. The samples are written out again with a fresh 44-byte header, so whisper.cpp only reads a file the server wrote, and a recording whose peak is near silence is answered with no text without running anything. The recording lives in a temporary directory only while whisper.cpp reads it (the job directory is 0700; in native mode the recording is 0600, in Docker mode only the mounted `in/` directory is opened up to 0755/0644 so the container's unprivileged user can read it), and is never stored, logged or audited (the log line has its length and the number of characters, never the text). One transcription runs at a time, one more waits, the rest get 429. Building the image, removing it, downloading or removing a model and changing the settings need a request from this computer or the `ADMIN_TOKEN` and are audited (`speech.install`, `speech.uninstall`, `speech.model.install`, `speech.model.remove`, `speech.settings` with the mode, model, language and whether a path is set, never the path).
- **Image**: `void-whisper:local`, built on this machine from `docker/whisper/` on **Build image** (`docker build --pull`; the base `debian:trixie-slim` pinned by digest, whisper.cpp at a pinned release whose source archive must match its SHA-256, two compile jobs so the build stays within about 1.5 GB of memory). The contract label is a hash of that directory; an image built from other files is **Other version** and not used. Not offered while Void Server runs in Docker.
- **Each transcription** is `docker run --rm` with `--network none`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 65534:65534`, `--memory 1536m --memory-swap 1536m`, at most 4 CPUs, `--pids-limit 64`, `--ulimit nofile=256:256`, a 16 MB `/tmp` tmpfs (`nosuid,nodev,noexec`), `--log-driver none`, and two read-only bind mounts: the job directory holding `audio.wav` and the chosen model file. The text comes back on stdout, capped at 256 KB; the container is killed after 60 s plus 3 s per second of audio. Containers carry `org.void-server.role=whisper-transcribe` and the instance label, and the server removes only its own leftovers at startup.
- **Models** are fetched only on the owner's click, over https from one pinned revision of the whisper.cpp model repository, and kept only when their SHA-256 matches (`utils/verified-download.js`); they live in `data/speech/models/`. Every redirect is followed by hand and must stay on https on `huggingface.co` or `hf.co` (and their subdomains, where the CDN is), and a download stops as soon as it is larger than the model's pinned size.
- **Native mode** (`data/speech/settings.json`, `mode: "native"`) runs the owner's own `whisper-cli` with the server's permissions, off by default, chosen through `PUT /api/speech/settings` (the page asks for confirmation and keeps a warning in view). It reads only the rewritten recording and the model file, with only `PATH`, `HOME` and `LANG` from the server's environment, in its own process group killed as a whole on timeout or cancel. A configured path must be absolute and name an executable called `whisper-cli` that answers `--version` as whisper.cpp's does. The path is returned only by `GET /api/speech/settings`.
- **Microphone**: the app's `Permissions-Policy` allows the microphone for its own origin only (`microphone=(self)`), so only Void Server's pages, never a frame from elsewhere, can ask for it; camera and geolocation stay off.

## Audio Preview

The Audio pages play a track or a mood preview by running its code (Tone.js or Strudel) in the browser (`client/src/components/audio/AudioPreviewPlayer.jsx`, `client/src/utils/audio-preview-frame.js`, `client/src/utils/strudel-preview-frame.js`, `client/src/utils/player-frame.js`). A track from a peer is held until you approve it ([FEDERATION.md](FEDERATION.md#sharing-audio)), but approval is a judgement about music, not a code review, so the code is treated as untrusted wherever it came from. The aim is that the player can neither act as the owner nor contact any host, the app's own included.

- **Frame**: the app's `<iframe sandbox="allow-scripts">` is built from `srcdoc`. Without `allow-same-origin` it has an opaque origin: it cannot read the app's `localStorage` (where the owner key lives), `sessionStorage`, IndexedDB or cookies, and cannot reach the app's document. Popups, top-level navigation, form submission, downloads and modals are off. It holds a **wrapper** document with no script, and the player is a second sandboxed frame (`allow-scripts`, `allow="autoplay"`) nested inside it. The nesting is what stops the player navigating itself, see below.
- **No network**: the wrapper and the player carry the same content security policy, `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline'; connect-src data: blob:; img-src 'none'; media-src 'none'; font-src 'none'; frame-src 'none'; child-src 'none'; worker-src blob:; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types default`, and DNS prefetching is switched off. The policy names no host anywhere, so the browser refuses a request to any host from fetch, XHR, WebSocket, EventSource, a beacon, WebTransport, an image, media, a font, a stylesheet, a script, a `<link>`, a form or `<base>`. `connect-src` allows `data:` and `blob:` only, because Tone.js fetches the AudioWorklet modules it makes as `blob:` URLs. Such a URL is the player's own and names no host. The engine builds go in as `data:` scripts: the app imports the installed `tone` package's `build/Tone.js` as text (the version the server-side renderer runs), and the Strudel build comes from the owner's verified install. The frame loads nothing from any URL.
- **When the policy refuses something**: the player listens for `securitypolicyviolation` and sends the app the blocked URL (or a keyword such as `eval`), once per host and at most 8 times. The app reads the host from the URL itself and shows nothing else of it. The player then shows a note under its controls, so a Tone.js track that loads samples from the web (`Tone.Sampler` with a `baseUrl`, say) is seen to play without them rather than seeming broken. Its render refuses the same URLs. The bundled library tracks load nothing from the network, which a unit test checks.
- **What CSP does not cover**: the player's first script runs before any engine or track code. It removes WebRTC (`RTCPeerConnection`, `webkitRTCPeerConnection`, `RTCDataChannel` and the other `RTC*` constructors), speech synthesis and recognition (Chrome's voices can be remote) and `XSLTProcessor`, and makes them impossible to put back. A frame inside the player would be a fresh realm that has them again. Some elements also reach a host that the policy does not stop: Chromium fetches `<link rel="prerender">` with a GET to any host despite `default-src 'none'`, and fires no `securitypolicyviolation`. So the same script keeps two kinds of element out of the player's documents, neither of which Tone.js or Strudel needs. The first is frames (`iframe`, `frame`, `object`, `embed`, `fencedframe`, `portal`). The second is the elements that reach a host or navigate (`link`, `script`, which can hold speculation rules, `meta`, which can refresh, `base`, `a`, `area`, `form`). The player's own `<meta>` and `<script>` tags are in its source, not added later.
  - `document.createElement` and `createElementNS` refuse them, in any document.
  - The DOM methods that put a node into a tree refuse a node that is one of them or holds one: `appendChild`, `insertBefore`, `replaceChild`, `append`, `prepend`, `replaceChildren`, `moveBefore`, `after`, `before`, `replaceWith`, `insertAdjacentElement`, `Range.insertNode` and `surroundContents`. So do `importNode` and `adoptNode`.
  - The check goes by the element's HTML-namespace local name, through DOM accessors captured before track code runs, so redefining `Symbol.hasInstance` or `Function.prototype.call` does not get past it.
  - `customElements.define` refuses a customized built-in of any of them (`class extends HTMLLinkElement`, which `new` would construct without `createElement`).
  - `document.execCommand` throws, since it makes elements of its own (`createLink` makes an `<a>`).
  - `XMLHttpRequest` parses HTML and XML outside Trusted Types, so it refuses `responseType = 'document'` and `responseXML` is always `null`.
  - Trusted Types allows one `default` policy, created by that script. It lets `eval` and `Function` take strings, because track code runs that way, and takes script URLs only from `data:` and `blob:` (the engines' AudioWorklet modules). Every HTML sink (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `srcdoc`, `DOMParser`, `createContextualFragment`, `setHTMLUnsafe`) throws. The sanitizing `setHTML` and `Document.parseHTML` drop frame elements.
  - The `contentWindow`, `contentDocument` and `getSVGDocument` accessors answer `null`.

  These guards are a list of the DOM routes known and tested (below), not a proof that no other route exists: a browser feature that adds a new way to parse markup or insert a node would need adding. The player also cannot step the tab's session history (`history.back`, `forward`, `go`), which belongs to the app. Tone.js keeps time in a worker made from a `blob:` URL. A worker inherits the policy, has no WebRTC and no DOM, so it reaches no more than the player does.
- **Navigation**: a frame can always navigate itself (`location.href`, `location.replace`, `window.open(url, '_self')`; links and meta refresh are refused elements here), and the Navigation API that could cancel that is off for opaque origins. Because the player is nested, each such navigation is checked against the wrapper's `frame-src 'none'` and refused: the player is replaced by an error page and nothing is fetched. **What remains:** Chromium still opens a TCP connection to the named host (resolving its name first) before it refuses, with no request sent on it. So a track can make the owner's browser connect to a host of its choice, which shows the owner's IP address, and a host name can carry a few bytes through DNS. It cannot send the track's state or anything of the app's.
- **Tested** in Chromium by `tests/unit/client-player-frame-isolation.test.js`. A page at a local app origin embeds each frame (Tone.js and Strudel) as the app does and plays tracks that try these routes:
  - Requests: fetch, `fetchLater`, XHR, WebSocket, EventSource, beacon, WebTransport, image (also with `attributionsrc`), audio element, video poster, SVG `<use>` and `<image>`, CSS `@import` and `url()`, font, script `src`, `window.open` with `attributionsrc`, and a blob worker's fetch, WebSocket and `importScripts`.
  - Host-reaching elements: `<link>` of every kind that fetches or hints (prerender, prefetch, preconnect, dns-prefetch, modulepreload, preload, stylesheet, next, icon, manifest, expect), a namespaced `x:link`, speculation rules, meta refresh, `<base>`, `<a>` and `<area>` with `ping`, `<form>` and `execCommand('createLink')`. Each is refused when made, and when inserted from a template's inert content, and `<link>` as a customized built-in.
  - WebRTC: directly, after putting the constructor back, and in a worker.
  - Navigation: popup, top and wrapper navigation, self-navigation by `location.href`, `location.replace`, `window.open(url, '_self')`, a link and a meta refresh, and `history.back` and `go(-1)`.
  - Frames: `createElement`, `createElementNS`, each HTML sink, XHR with `responseType = 'document'` from a `blob:` and a `data:` URL, `responseXML`, and each insertion method above. The frame inserted is a real one (from a `<template>`'s inert content the test adds) whose document would open a WebRTC connection. The frame routes also cover a frame nested in other elements, in a fragment, in a closed shadow root, in another document, from `importNode` and `adoptNode`, from a customized built-in (with an `extends` getter that changes its answer), with `Symbol.hasInstance` redefined, from `setHTML` and `Document.parseHTML` with declarative shadow roots, and a template's whole content.

  For each route a local outside host (HTTP plus a UDP socket for STUN and QUIC) must receive nothing, except the bare connection described above. The player must report no frame. The same file plays two library tracks with the real Tone.js build under the policy, and checks the blocked-resource note.
- **Other browsers**: the sandbox, the nesting and the policy are standard. Trusted Types is not in every browser. Where it is missing, the HTML sinks stay open: track code can parse a child frame straight into the player's document (`innerHTML`), which no insertion guard sees, and get WebRTC back in it. The tests run in Chromium only.
- **Messages**: the app and the player talk only by `postMessage`. The app takes a message only from its own player's window (the wrapper's only frame) at the opaque origin, and rebuilds it from the fields it knows (`ready`, `playing`, `stopped`, `blocked`, `error` with a bounded text, `progress` with finite numbers and at most 64 instrument volumes, `resource-blocked` reduced to the URL's host, a known keyword or a scheme). Nothing from the player is used as markup. The player takes commands only from the app (its parent's parent) at the app's origin. What the app sends is the track's own code and playback commands, never a credential.
- **Starting audio**: both frames have `allow="autoplay"`, so browsers that delegate autoplay let the player start on the click made in the app. Where the browser wants the click inside the frame's own document (Safari), the player lays the invisible frame over its play button and asks for one more click.
- **Strudel tracks** add what the offline render page has. `Math.random` is seeded like the render page's, and `fetch` answers only from the sample files the server returned for that code from `POST /api/audio/engines/strudel/preview`, which runs the Strudel checks first (422 refuses code that names a remote URL). The app fetches the build from `GET /api/audio/engines/strudel/build` with the owner credential; the frame itself never fetches it. The player plays at most the render's length.

The server-side renderer never runs this code in the owner's browser: see [Audio Renderer](#audio-renderer).

## Walkthroughs

`/api/walkthroughs` ([WALKTHROUGHS.md](WALKTHROUGHS.md)) stores scenarios and sessions; reads are open and every write needs the owner key. Scenarios run only in the owner's browser, in same-origin frames of the stream page (the app sends `X-Frame-Options: SAMEORIGIN`).

- **Validation**: `target.route` must be a same-origin path; `step.action` is a `namespace.name` page action or one of the four DOM actions (`click`, `type`, `scroll`, `hover`), anything else is refused. Selectors and typed text are capped at 500 characters, scroll targets and timeouts are bounded (a DOM step waits at most 60 s for its element), and a `type` selector may not mention `password` or `type=file`. Loop sessions take `loop` (boolean) and `loopPauseSec` (integer 0 to 600) only.
- **DOM actions stay on the app**: they act only on a frame document whose origin is the app's own, `click` refuses links and submit buttons that resolve to another origin (or a `javascript:` URL), and `type` refuses password and file inputs by the element's real type, not just the selector.
- **Stopping is immediate**: stop cancels the running step and the pause between loop runs and clears their timers.

## Follow-ups

- With `FEDERATION_AUTH_MODE=off` (the default) the federation public reads (status, peer list, DHT nodes, statistics, sync state) and the peer protocol answer unauthenticated callers. Admin routes always need a local caller or the owner, and memory and audio transfer always needs a signed request from a `verified` or `trusted` peer. Setting a mode closes everything but the manifest, identity and ping, but it also shuts out other void-servers, which send no token ([FEDERATION.md](FEDERATION.md#auth-modes-and-tokens)); a server that takes part in the network has no way yet to keep its public reads to its peers.

## File Permissions

Critical files use restrictive permissions:

```
data/.secret-key          0600 (owner read/write only)
data/.owner-key           0600 (owner read/write only)
data/secrets.json         0600 (owner read/write only)
data/audit/               0700, each YYYY-MM.jsonl 0600
data/logs/                0700, client-errors*.jsonl 0600
data/incidents/incidents.json 0600
data/notifications/notifications.json 0600
data/queues/<owner>/<name>.json 0600
data/policy/               0700, rules.json and violations*.jsonl 0600
data/void-plugin-discord/ settings.json, state.json, trust.json, archive*.jsonl 0600
data/void-plugin-livecode/ state.json, keys.json 0600
data/void-plugin-finetune/ datasets/<id>/ and jobs/<id>/ 0700, dataset files, job.json, config.yml, train.log, settings.json 0600
data/void-plugin-devtools/sessions/ 0700, <id>.json 0600
data/void-plugin-vocals/  takes/ 0700, takes/<id>.json, takes/<id>.wav, settings.json 0600
data/void-plugin-blender/ renders/ and work/ 0700, renders/<id>.json, renders/<id>.png|.mp4, work/<id>/job.json, settings.json 0600
data/backups/snapshots/   0700 directories, 0600 files (also in the mirror)
data/models/id_ed25519    0600 (owner read/write only)
```

## Audit Checklist

To verify security posture:

```bash
# Check for tracked secret files
git ls-files --cached | grep -E "(secret|\.key|\.pem)"

# Check git history for deleted secrets
git log --all --full-history -- "*.key" "*secret*" "*.pem"

# Verify .gitignore excludes data/
grep "data/\*" .gitignore

# Test pre-commit hook
echo 'sk-test1234567890abcdef' > test.txt
git add test.txt
git commit -m "test"  # Should be blocked
rm test.txt
```

## Reporting Issues

If you discover a security vulnerability, please report it privately rather than opening a public issue.
