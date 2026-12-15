# void-plugin-knowledge

Reference sources for memory. Add a Wikipedia article or a web page (documentation, an article); its text is fetched once, cleaned as untrusted input, cut into passages and stored as memories, each with where it came from: URL, title, retrieval date and, for Wikipedia, the revision id and the content license. Refreshing a source stores a new revision beside the old one instead of overwriting it, so the memory graph shows how the source changed. Passages that match a chat message are offered to chat with their source.

Knowledge hoarded is knowledge lost: this keeps what you read, attributed and in its history, in the memory you run yourself. Nothing is fetched until you add or refresh a source; there is no background crawling. The design is in [ADR 0029](../../docs/decisions/0029-reference-knowledge-in-the-plugins-own-memory-scope.md).

## Using it

Open **Knowledge** in the sidebar.

- **Add**: type a Wikipedia title (with its language code, `en` by default) or paste a URL. A Wikipedia URL (`https://<lang>.wikipedia.org/wiki/<Title>`, the mobile site or `/w/index.php?title=`) is read as that article; any other `http(s)` URL as a page. A source already in the list is refused with a pointer to it: refresh it instead.
- **Refresh** fetches the source again. An unchanged one only records the check. A changed one gains a revision: passages with the same text keep their memories, a changed passage becomes a new memory that **supersedes** the one it most resembles (at least half their words shared), new passages are added, and passages the source no longer has are **retired**: their memories stay in the graph, they are no longer offered to chat. A new Wikipedia revision whose readable text is the same writes nothing. A passage whose memory you deleted (Memories) is written again on the next refresh, changed or not.
- **Archive** stops offering a source to chat; its memories stay. Restore it any time.
- **Delete** (after a confirmation) removes the source, every revision of it and every passage stored from it from your memory; a passage you moved to another scope stays. The same source can be added again afterwards as a fresh first revision.
- **Revisions** lists every stored revision with its retrieval date, a link to the text as it was retrieved (Wikipedia's `oldid` permalink), the passage count and what changed.
- **What chat would see** runs a message against your sources and shows the exact text chat would be sent, which passages it holds (whole or shortened), and why the others are left out.

The memories are in the scope `plugin:knowledge` (Memories › scope filter), with the source `web`, the category `discovery`, the tags `knowledge` and `wikipedia` or `web-page`, and the provenance line as their context, for example `Wikipedia (en): "Graph database", revision 1250000001 of 2026-11-02, retrieved 2026-12-13 · https://en.wikipedia.org/w/index.php?oldid=1250000001 · Creative Commons Attribution-Share Alike 4.0`. Wikipedia text keeps its license (CC BY-SA): the attribution travels with every passage. You can edit or delete these memories on the Memories page like any other; the plugin never does.

Needs the memory graph (Neo4j). Without it the page says so and adding or refreshing waits; embeddings follow in the background through the same job as **Re-embed** on the Hygiene tab, so a passage is found by keyword at once and by meaning once the embedding model has run.

## Fetching

Every fetch goes through the server's `web` capability ([PLUGINS.md](../../docs/PLUGINS.md#web-pages-web-capability)): public `http(s)` addresses on the default ports only, checked again after DNS and on every redirect (at most 5; a Wikipedia fetch is only redirected within `*.wikipedia.org`, a page only within its own host or its `www.` twin, and a page that moved to another site is refused with its new host named, so you add that address yourself), at most 5 MiB within 20 seconds, no cookies or credentials, and a User-Agent naming void-server, this plugin and the project URL (`void-server/<version> (knowledge plugin; +https://github.com/ClawedCode/void-server)`), as the Wikimedia API asks. Wikipedia articles come from the MediaWiki REST API (`/w/rest.php/v1/page/<title>/with_html`), which names the revision, its time and the license. Pages may be HTML, plain text or Markdown; other types are refused.

## Cleaning and passages

Fetched text is untrusted ([AI-SAFETY.md](../../docs/AI-SAFETY.md#untrusted-input-sanitizer)):

- HTML is read in one linear pass and never rendered: scripts, styles, navigation, headers, footers, forms, figures, hidden elements and page furniture (Wikipedia's reference markers, reference lists, infoboxes, navboxes, hatnotes) are left out; a page with `<main>` or `<article>` is read from there. Wikipedia's closing sections (References, Notes, External links, See also, Further reading...) are dropped.
- Hidden characters (zero-width, bidirectional controls, tag characters, soft hyphens) and control characters are removed and counted per revision, known secrets are scrubbed, and `{{`/`}}` are broken apart. The title (the page's `<title>` or first heading, or Wikipedia's title) is cleaned the same way and put on one line before it heads the passages, the provenance and the chat source line.
- Passages are about 1000 characters (at most 1500), grouped under their heading path (`Title › Section › Subsection`, which starts the memory text), at most 200 per revision.
- Each passage is checked for prompt-injection signals. A flagged passage is stored (it is what the source says) and marked, but never offered to chat. Only the signal codes are kept.

## Chat

The plugin registers one chat context provider, `passages` ([PLUGINS.md](../../docs/PLUGINS.md#chat-context-chatcontext-capability)): on each chat turn it searches the `plugin:knowledge` scope for the message and offers the best passages from the latest revision of sources that are not archived, each under a line such as `From "Graph database" (Wikipedia en, revision 1250000001, retrieved 2026-12-13):`. A passage whose vector match is below 0.5 cosine is left out, as is any flagged passage, so most messages get nothing. The offer is sized to the provider's cap of 300 tokens (the server's estimate, characters / 4): up to 3 passages, shortened at a word (ending in `…`, heading line kept) when they do not fit whole, never to less than 400 characters each, so a tight fit sends fewer passages rather than stubs. **What chat would see** shows that same text. The server can still cut the block when other plugins share the plugin-context budget. The server wraps the text as untrusted plugin data; turn it off on **Plugins › Connections**. Chat's own memory recall never reads the plugin's scope, so the passages reach a prompt only this way (or through an MCP client that names the scope).

## API

All routes are owner-only, under `/api/knowledge` (or `/api` plus the mount path):

| Route | Description |
|-------|-------------|
| `GET /status` | `{ graph, scope, sources, userAgent }` |
| `GET /sources` | Every source with its latest revision (passage counts, changes, signals; no passage list) |
| `GET /sources/:id` | One source with every revision, each with its passages' memory ids, signal codes and the memory each supersedes |
| `POST /sources` | `{ input, lang? }` adds a source and stores its first revision → `201 { source }`; `409 { sourceId }` when it is already a source; `503` without the memory graph; `422` when there is no readable text or a page redirected to another site; `400` when the ledger holds 500 sources. Every check runs before anything is written, including whether the article a title redirects to, or the page a URL redirects to, is already a source (20 a minute with refreshes and deletes; refused requests do not count) |
| `POST /sources/:id/refresh` | Fetches again → `{ changed, source }` |
| `PATCH /sources/:id` | `{ archived }` |
| `DELETE /sources/:id` | Deletes the source and the memories of all its revisions → `{ removed }` (`503` without the memory graph) |
| `GET /search?q=` | What chat would be sent for `q` (at most 500 characters): `sent: { text, tokens, maxTokens }` (`text` null for nothing) and the matching passages, each with `sent` and `shortened` or, when not sent, `reason`: `weak-match`, `earlier-revision`, `archived`, `injection-signals`, `not-in-ledger`, `over-budget` or `short-message` (60 a minute) |

Adding, refreshing, archiving and deleting are audited as `plugin.knowledge.source.add`, `.refresh`, `.archive` and `.delete` with the source id, kind, host and counts, never titles or text.

## Data

`data/void-plugin-knowledge/sources.json`: the ledger of sources and revisions ([DATA.md](../../docs/DATA.md#knowledge-plugin-datavoid-plugin-knowledge)). The passage text is in the memory graph, not here.

## Capabilities

`web` (fetch public pages), `memoryScope` (write, link and search memories in `plugin:knowledge` only; removal only when you delete a source, or to undo a write the ledger could not record) and `chatContext` (offer passages to chat).
