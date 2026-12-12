# Architecture decisions

Decisions the project has already made, with the reasons and what follows from them. Active work and open questions stay in [PLAN.md](../../PLAN.md).

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-native-server-docker-infrastructure.md) | Native server, Docker infrastructure | Accepted |
| [0002](0002-data-directory-single-source-of-truth.md) | `data/` is the single source of truth for user data | Accepted |
| [0003](0003-owner-key-and-password-sessions.md) | Owner key and password sessions, deny-by-default API | Accepted |
| [0004](0004-plugin-capabilities.md) | Plugins get declared capabilities, not raw access | Accepted |
| [0005](0005-changelog-fragments.md) | Changelog fragments instead of editing CHANGELOG.md | Accepted |
| [0006](0006-optional-feature-switches.md) | Optional features are switches that never delete data | Accepted |
| [0007](0007-neo4j-memory-and-federation-store.md) | Neo4j is the memory and federation store | Accepted |
| [0008](0008-federation-shares-memories-not-chat.md) | Federation shares memories between servers, not chat | Accepted |
| [0009](0009-peer-discovery-relay-and-dht.md) | Peer discovery: relay by default, DHT kept | Accepted (DHT-only superseded) |
| [0010](0010-ollama-only-embeddings.md) | Embeddings come from Ollama only | Accepted |
| [0011](0011-token-gated-federation-access.md) | Token-gated access to shared memories | Accepted |
| [0012](0012-no-shell-strings.md) | Processes run with argument arrays, never shell strings | Accepted |

## Writing a new record

Copy the shape of an existing file: `NNNN-short-title.md` with the next number, and the sections **Status** (Proposed, Accepted, Superseded by NNNN), **Context**, **Decision** and **Consequences**, plus the sources it rests on. Don't rewrite an accepted record when a decision changes: add a new one and mark the old one superseded. Add it to the table above.
