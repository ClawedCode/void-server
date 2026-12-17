# Architecture decisions

Decisions the project has already made, with the reasons and what follows from them. Active work and open questions are [GitHub issues](https://github.com/ClawedCode/void-server/issues).

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-native-server-docker-infrastructure.md) | Native server, Docker infrastructure | Accepted |
| [0002](0002-data-directory-single-source-of-truth.md) | `data/` is the single source of truth for user data | Accepted |
| [0003](0003-owner-key-and-password-sessions.md) | Owner key and password sessions, deny-by-default API | Accepted |
| [0004](0004-plugin-capabilities.md) | Plugins get declared capabilities, not raw access | Accepted |
| [0005](0005-changelog-fragments.md) | Changelog fragments instead of editing CHANGELOG.md | Superseded by 0013 |
| [0006](0006-optional-feature-switches.md) | Optional features are switches that never delete data | Accepted |
| [0007](0007-neo4j-memory-and-federation-store.md) | Neo4j is the memory and federation store | Accepted |
| [0008](0008-federation-shares-memories-not-chat.md) | Federation shares memories between servers, not chat | Accepted (amended by 0031) |
| [0009](0009-peer-discovery-relay-and-dht.md) | Peer discovery: relay by default, DHT kept | Accepted (DHT-only superseded) |
| [0010](0010-ollama-only-embeddings.md) | Embeddings come from Ollama only | Accepted |
| [0011](0011-token-gated-federation-access.md) | Token-gated access to shared memories | Accepted |
| [0012](0012-no-shell-strings.md) | Processes run with argument arrays, never shell strings | Accepted |
| [0013](0013-issues-and-release-notes.md) | GitHub issues and release notes instead of PLAN.md and changelog fragments | Accepted |
| [0014](0014-published-memory-records.md) | Published memory records: signed, content-addressed and append-only | Accepted |
| [0015](0015-audio-engines.md) | Audio engines: Tone.js built in, copyleft engines installed by the owner | Accepted |
| [0016](0016-records-remote-pin-by-cid.md) | Records are pinned remotely by their CID, never re-uploaded | Accepted |
| [0017](0017-embedding-model-versioning.md) | Every memory records the model that embedded it | Accepted |
| [0018](0018-response-quality-signals.md) | Response quality: separate local signals, never one score | Accepted |
| [0019](0019-explainable-memory-recall.md) | Memory recall is explainable: graph in the fusion, decay shielded by importance, budgeted context, cited replies | Accepted |
| [0020](0020-shared-tracks-carry-samples-by-hash.md) | Shared Strudel tracks carry their sample files by hash | Accepted |
| [0021](0021-memory-graph-reasoning.md) | Memory graph reasoning: entities, supersession and contradictions by review, never by deletion | Accepted |
| [0022](0022-plugin-chat-context-and-bus.md) | Plugins add chat context as labelled, budgeted data and talk over a declared, typed bus | Accepted |
| [0023](0023-signed-plugin-statements.md) | Plugin listings and reviews are signed statements shared through federation | Accepted |
| [0024](0024-federation-bootstrap-package.md) | The federation protocol is one package (`@clawedcode/federation-bootstrap`), and void-server runs on it | Accepted |
| [0025](0025-chat-retries-reasoning-and-local-voice.md) | Chat: retries are branches, reasoning is kept apart, voice stays on the device | Accepted |
| [0026](0026-memory-visualization-on-the-owners-machine.md) | Memory visualization is computed on the owner's machine, bounded, and read-only | Accepted |
| [0027](0027-record-burns.md) | Record burns: an on-chain SPL burn bound to a record's CID by its memo | Accepted (amended by 0036) |
| [0028](0028-canons-govern-published-records.md) | Canons: signed curation lists govern published records; servers subscribe, local memory wins | Accepted |
| [0029](0029-reference-knowledge-in-the-plugins-own-memory-scope.md) | Reference knowledge lives in the plugin's own memory scope, fetched through an SSRF-safe web capability, append-only | Accepted |
| [0031](0031-federation-chat-plugin.md) | Peer chat is a plugin on a sealed-message capability, without engagement mechanics | Accepted |
| [0032](0032-local-dictation-with-whisper-cpp.md) | Local dictation: whisper.cpp on the owner's machine, set up like an audio engine | Accepted |
| [0033](0033-own-plugin-statements-pinned-on-ipfs.md) | The owner's own plugin statements are pinned on IPFS, and on Pinata by CID | Accepted |
| [0034](0034-calendar-subscriptions-are-a-read-only-layer-behind-a-secret-address.md) | Calendar subscriptions are a read-only layer, fetched on the owner's say, behind an address kept as a secret | Accepted |
| [0035](0035-knowledge-sources-refresh-on-an-opt-in-schedule.md) | Knowledge sources refresh on an opt-in, per-source schedule through one bounded job | Accepted |
| [0036](0036-record-burn-endorsements.md) | Record burn endorsements: other wallets' burns count apart from the author's, never instead of it | Accepted (amends 0027) |

## Writing a new record

Copy the shape of an existing file: `NNNN-short-title.md` with the next number, and the sections **Status** (Proposed, Accepted, Superseded by NNNN), **Context**, **Decision** and **Consequences**, plus the sources it rests on. Don't rewrite an accepted record when a decision changes: add a new one and mark the old one superseded. Add it to the table above.
