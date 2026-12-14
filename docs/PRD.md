# Product Requirements

What void-server is, who it is for, what it must do, and what it must never do. It describes the product as built; active work is in [GitHub issues](https://github.com/ClawedCode/void-server/issues) and the reasons behind the shape are in [decisions/](decisions/README.md).

## What it is

A self-hosted, plugin-based creative platform that one owner runs on their own machine. It combines an AI chat with a long-term memory graph, media tools (image generation, code-to-video and audio rendering, quality checks), optional federation with other instances, and a plugin system for everything else. The server runs natively under PM2 with Neo4j and IPFS in Docker ([0001](decisions/0001-native-server-docker-infrastructure.md)); everything the owner creates lives in `data/` ([0002](decisions/0002-data-directory-single-source-of-truth.md)).

## Who it is for

- **The owner**: one person who installs and runs the server, uses it from the machine itself or from their own devices over the LAN or a tailnet ([REMOTE-ACCESS.md](REMOTE-ACCESS.md)), and holds the owner key or password. Every API action is theirs.
- **Plugin authors**: people writing plugins for their own server or for others to install ([PLUGINS.md](PLUGINS.md)).
- **Federation peers**: other void-server instances that exchange memories with this one under signatures, trust levels and token gating, and keep copies of each other's published records ([FEDERATION.md](FEDERATION.md)).
- **Coding agents** the owner connects over MCP to the memory graph ([MCP.md](MCP.md)).

There are no other user accounts: no sign-up, no roles beyond the owner, peers and MCP clients.

## Core capabilities

| Area | What the owner gets | Docs |
|------|---------------------|------|
| AI chat | Chats with branches and folding, prompt templates and staged prompts, several harnesses and backends with presets, fallback chains and a usage ledger | [CHAT.md](CHAT.md), [PROMPTS.md](PROMPTS.md), [AI-PROVIDERS.md](AI-PROVIDERS.md) |
| Memory | A Neo4j memory graph with hybrid (vector + full-text) search, scopes, an inbox for memories waiting for review, hygiene and re-embedding | [MEMORIES.md](MEMORIES.md) |
| AI safety | Untrusted input marked as data, prompt-injection signals, owner-written output policy, agent-safety helpers | [AI-SAFETY.md](AI-SAFETY.md) |
| Media | Image generation with the owner's backends, a code-to-video renderer, offline audio rendering with Tone.js or an opt-in Strudel engine the owner installs, quality gates (flash safety, frame checks, quality score), vision analysis | [IMAGEGEN.md](IMAGEGEN.md), [MEDIA.md](MEDIA.md) |
| Plugins | In-tree core plugins and plugins installed from the Plugins page, with declared capabilities, pages, nav entries, palette actions, dashboard widgets, MCP tools, jobs and queues | [PLUGINS.md](PLUGINS.md) |
| Federation | Peer discovery (relay or DHT), signed memory exchange, trust gating, IPFS pinning, token-gated access | [FEDERATION.md](FEDERATION.md), [DISCIPLES.md](DISCIPLES.md) |
| Published records | A shared memory published as a signed, content-addressed record that is never changed; corrections, notes and withdrawals as new records; import by CID and mirroring between peers so records outlive the node that published them | [MEMORIES.md](MEMORIES.md#publishing-a-record), [FEDERATION.md](FEDERATION.md#published-records), [0014](decisions/0014-published-memory-records.md) |
| Wallet | Encrypted wallets used for token gating and signing | [SECURITY.md](SECURITY.md#encryption) |
| Operations | Dashboard with System Health and Network exposure, logs (server, audit, browser errors, incidents), notifications, scheduler jobs, snapshots and backups, a safe self-updater, `npm run doctor` | [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [DATA.md](DATA.md) |
| Walkthroughs | Scripted, recordable tours of the app | [WALKTHROUGHS.md](WALKTHROUGHS.md) |

Optional parts (wallet, federation, IPFS, audio, browser profiles, renders, plugin workers, walkthroughs, image generation) can be switched off in Settings › Features without losing data ([0006](decisions/0006-optional-feature-switches.md)).

## Requirements that hold everywhere

- **Owner first:** every `/api/*` and `/wallet/api/*` route requires the owner unless it is on the short public list in `server/middleware/owner-gate.js` ([0003](decisions/0003-owner-key-and-password-sessions.md)).
- **Local by default:** memories, embeddings ([0010](decisions/0010-ollama-only-embeddings.md)) and files stay on the owner's machine unless the owner shares them.
- **Recoverable:** writes are atomic, snapshots copy all of `data/`, a failed migration leaves the server in degraded mode instead of creating fresh data, and a failed update prints the exact rollback command.
- **Explainable failures:** a page that cannot load says what failed and offers a retry; a feature that is off says so ([UX.md](UX.md)).
- **Accountable:** owner actions are audited with ids and counts, never secrets or message text ([SECURITY.md](SECURITY.md#audit-log)).

## Must not

Each line is a rule the code or a guard already enforces; the link says where.

- **Must not store user data outside `data/`.** Code resolves data paths through `server/utils/data-dir.js`; plugins write only to `ctx.dataDir` ([DATA.md](DATA.md), [PLUGINS.md](PLUGINS.md#plugin-data-storage)).
- **Must not run shell strings.** Processes start with `execFile`/`spawn` and argument arrays; `tests/unit/no-shell-exec.test.js` fails otherwise ([0012](decisions/0012-no-shell-strings.md)).
- **Must not expose owner routes without the owner gate.** New routes are owner-only by default; routes outside the gated prefixes fail `tests/unit/guards/route-prefixes.test.js` ([SECURITY.md](SECURITY.md#owner-key)).
- **Must not decide who is the owner by network address alone.** Auto-unlock needs a loopback peer, no non-loopback forwarded client, a local `Host` and, when sent, a loopback `Origin` and a same-origin `Sec-Fetch-Site`; everyone else signs in ([SECURITY.md](SECURITY.md#owner-key)).
- **Must not auto-approve or auto-publish generated media.** An AI review loop never approves, rejects or exports; only an owner click approves a creation, only a flash-safe render can be approved, and only approved creations are pinned or exported. Generated worlds reach the MUD library only by an explicit promote ([SECURITY.md](SECURITY.md#animation-plugin), [SECURITY.md](SECURITY.md#mud-world-lab)).
- **Must not auto-accept memories from other servers.** Federation, marketplace and published record imports wait in the memory inbox for the owner's review and reach models only as untrusted data; a mirrored correction of an imported memory waits there too ([SECURITY.md](SECURITY.md#imports-wait-for-review), [AI-SAFETY.md](AI-SAFETY.md)).
- **Must not alter or delete a published record.** The record store writes each record file once and only appends to its log, an own record has no drop path, every unpin path refuses an own record's block, and a snapshot restore never replaces a record file; a correction or withdrawal is a new record. The owner can still remove files by hand, so permanence across the network rests on other servers' copies ([SECURITY.md](SECURITY.md#published-records), [0014](decisions/0014-published-memory-records.md)).
- **Must not operate third-party accounts.** A bot runs only with the owner's own token on the owner's own server, in allowlisted channels, in dry run until the owner confirms going live (Discord presence plugin). void-server never installs or signs in to Tailscale, never offers Funnel, and never replaces or turns off a `tailscale serve` target that is not its own ([SECURITY.md](SECURITY.md#discord-presence-plugin), [SECURITY.md](SECURITY.md#network-exposure)).
- **Must not strip provenance from generated images.** Image bytes are stored as the backend returned them, EXIF and watermarks included ([SECURITY.md](SECURITY.md#image-generation)).
- **Must not log, return or broadcast secrets or message text.** Secrets are write-only through the API and registered with the scrubber; logs and audit entries carry ids, codes, hashes and lengths ([SECURITY.md](SECURITY.md#secret-scrubber), [AI-SAFETY.md](AI-SAFETY.md)).
- **Must not run untrusted code or HTML outside the sandbox.** Generated HTML and code run only in the locked-down renderer (no network) or a `sandbox="allow-scripts"` iframe without `allow-same-origin` ([SECURITY.md](SECURITY.md#render-isolation)).
- **Must not bundle copyleft engines.** Void Server stays MIT: an engine under a copyleft license (Strudel, AGPL-3.0-or-later) is a separate program the owner installs into `data/vendor/` from pinned, hash-checked releases, and is never in the repository, the lockfiles, the client bundle or the Docker image; `tests/unit/guards/no-strudel-bundled.test.js` fails otherwise. Nothing installs an engine for a track that needs one ([0015](decisions/0015-audio-engines.md)).
- **Must not delete data when a feature is switched off.** The feature gate hides and suspends; data stays ([0006](decisions/0006-optional-feature-switches.md)).
- **Must not give plugins raw access to core.** Plugins get a capability-scoped `ctx` and must not `require` files under `server/` ([0004](decisions/0004-plugin-capabilities.md)).
- **Must not let tests touch real data or services.** Unit tests run with a throwaway data dir and dead service ports; test code refuses any Neo4j but the test instance ([TESTING.md](TESTING.md)).
