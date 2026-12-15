# 0029. Reference knowledge lives in the plugin's own memory scope, fetched through an SSRF-safe web capability, append-only

**Status:** Accepted

## Context

The owner wants the memory to keep reference material (Wikipedia articles, documentation) and to learn "how its knowledge evolved" ([#295](https://github.com/ClawedCode/void-server/issues/295)). That needs three things plugins could not do: fetch an arbitrary public page, write memories, and keep the fetched text apart from the owner's own memories. Each is a path past [ADR 0004](0004-plugin-capabilities.md)'s boundaries: a URL the owner pastes can point at this machine or its network (SSRF), a plugin that writes memories could overwrite or delete them, and a web page is text someone else wrote that would otherwise reach prompts and federation exports as the owner's own.

## Decision

**A `web` capability fetches public pages, and nothing else.** `ctx.services.web.fetch(url)` is a GET through `server/lib/safe-fetch.js`: `http(s)` on the default ports, no credentials in the URL, a host that is public as written and as resolved. The DNS check runs inside the connection's own lookup, so the address connected to is the address checked and a name that resolves (or rebinds) to a private address is refused; every redirect (at most 5) is checked the same way. The body is read up to a cap after decompression (5 MiB at most), within one deadline (30 s at most); only text types are returned. The request carries a User-Agent naming void-server, the plugin and the project URL, and nothing the plugin chooses beyond `accept`, so it sends no cookies or credentials. Each plugin may make 60 fetches a minute, 4 at a time.

**A `memoryScope` capability writes memories into the plugin's own scope, append-only.** A new scope kind, `plugin:<short-name>`, belongs to one plugin. The capability adds memories (all or none, embedded afterwards in batches), reads and searches its own scope only (a new `only` option of the hybrid search leaves shared memories out), and links its own memories with `SUPERSEDES` ([ADR 0021](0021-memory-graph-reasoning.md)), recorded `by: plugin`. It cannot edit or touch another scope. It can remove its own memories, but only for what the owner asked to forget (the knowledge plugin's **Delete** of a source, confirmed) and to undo a write whose next step failed, so a refused or half-finished add leaves no memory that no ledger lists; refreshing never removes. Text the plugin did not write is stored with the new untrusted source `web`, so recall wraps it as someone else's, MCP marks it `untrusted`, and it is never exported or pinned as the owner's; being scoped, it never leaves the server anyway ([ADR 0008](0008-federation-shares-memories-not-chat.md)).

**Chat reaches the knowledge only through the plugin's context provider.** Chat recall never activates a plugin scope, so reference passages do not crowd out the owner's memories. The knowledge plugin offers at most 3 matching passages per turn as plugin context ([ADR 0022](0022-plugin-chat-context-and-bus.md)), within its share of that budget, each under a line naming its source and revision, wrapped as untrusted, and switchable on Plugins › Connections.

**Refreshing is a new revision, never an overwrite.** The plugin's ledger (`data/void-plugin-knowledge/sources.json`) keeps every revision with its provenance (URL, retrieval time, Wikipedia revision id and license, or ETag and Last-Modified). Unchanged passages keep their memories, a changed passage becomes a new memory that supersedes the old passage it most resembles, and passages the source dropped are retired: kept, no longer offered. Nothing is fetched until the owner adds or refreshes a source.

**Fetched text is untrusted input at every step.** HTML is reduced to text in one linear pass and never rendered; hidden and control characters are removed and counted, secrets scrubbed, template braces broken; each passage is checked for injection signals, and a flagged passage is stored but never offered to chat.

## Consequences

- Plugins can now reach the public web and write memories; both are declared capabilities the owner sees, scoped and limited as above. A user-installed plugin declaring them can still fetch public pages and fill its own scope, so the Plugins page's capability list matters more.
- The SSRF check is per connection, so it holds for rebinding names; it does not cover a public host that proxies onward to a private one, which no client-side check can.
- The memory graph gains one scope kind and one untrusted source. Existing memories are unaffected; the Memories page lists the scope like any other, and the owner may edit or delete these memories as usual.
- Matching a changed passage to the one it replaces is a word-overlap heuristic; a heavily rewritten section shows as one passage retired and another added rather than a supersession.
- Embeddings follow writes in the background, so a fresh source is found by keyword at once and by meaning once the embedding model has run.

Sources: [#295](https://github.com/ClawedCode/void-server/issues/295), [plugins/void-plugin-knowledge/README.md](../../plugins/void-plugin-knowledge/README.md), [PLUGINS.md](../PLUGINS.md#web-pages-web-capability), `server/lib/safe-fetch.js`, `server/services/plugin-api/plugin-web.js`, `server/services/plugin-api/plugin-memory-scope.js`.
