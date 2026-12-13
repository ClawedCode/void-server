# Published memory records: design

Date: 2026-12-11. Status: awaiting approval.

## Intent

The manifesto's Phase 2 ("Immutable Storage") promises that published memories are content-addressed and permanent, that no central server can delete or modify them, that redundant storage keeps them alive, and that the system is append-only: memories are "never deleted, only annotated, contextualized, or superseded".

void-server pins memories to IPFS today, but a pin is not a record:

- the pinned JSON carries `pinnedAt: new Date()`, so the same memory gives a different CID each time (`serializeMemory`, `server/services/federation/memory-ipfs-service.js`);
- it is never signed in practice: the pin route and auto-pin pass plain graph properties, so the `federation` block in the pinned JSON is always `null`;
- `unpinMemory` removes the pin and wipes the CID from the memory;
- `importMemoryFromCid` checks no signature;
- nothing expresses "this replaces that", "this is a note on that" or "that was wrong";
- a published memory lives on the one node that pinned it.

This design adds a **published record**: a small signed document, addressed by its CID, that is never changed. Later phases build on it: a token burn (Phase 3) and a governance decision (Phase 4) both need a stable thing to point at.

## Goals

1. Publishing a memory produces one immutable, signed, content-addressed record.
2. Corrections, notes and withdrawals are new records that link to the old one. History is never rewritten.
3. A record can be verified by anyone holding only its bytes: who wrote it, and that it is intact.
4. Records survive the loss of the node that published them: peers hold copies.
5. The private memory graph keeps working as it does now: local memories stay editable and deletable.

## Non-goals

- Token burns, stakes and slashing (Phase 3). Nothing in the record format reserves a field for them: a burn transaction must name the record's CID, which exists only after the record does, so a burn will be its own receipt that links a transaction to a CID.
- Governance and a canonical set of records (Phase 4), and subscribing to another author's feed as a product feature.
- Announcing an author's latest record over the DHT, IPNS or the relay. Peers ask each other directly.
- Audio tracks. Records cover memories only.
- Changing the existing export/import and delta sync, the relay publish route, or the marketplace. They stay as they are.
- Converting existing pins into records automatically.

## Anti-goals

- **A record that changes.** If any path edits or re-signs a stored record, the design has failed.
- **Private data leaking.** A memory whose scope is not `shared` must never become a record. A record contains only the fields listed below: no local ids of other memories, no embedding, no chat ids, no file paths.
- **Forcing an owner to host other people's content.** An owner can always drop a copy of someone else's record and block an author.
- **Unverified content reaching the graph or a model.** A record from elsewhere is verified first, then waits in the memory inbox like every other import.
- **Claiming more than is true.** The owner controls their machine and can delete files by hand. The app never deletes its own published records; permanence across the network comes from other nodes holding copies. The docs and the UI say exactly that.

## Constraints

- House rules in `AGENTS.md`: no shell strings, user data only under `data/`, no try/catch where avoidable, theme variables for colour, toasts not alerts.
- Owner gate: every new `/api/*` route is owner-only unless it is a federation peer route, which goes through the existing trust gate.
- Publishing needs three optional features switched on: wallet (to sign), IPFS (to store) and federation. With any of them off, the publish actions are hidden. With the federation feature off the whole federation API is gated, so the record routes answer the standard feature-off 404 ([ADR 0006](../../decisions/0006-optional-feature-switches.md)). With the wallet or IPFS feature off, or no signing wallet set up, the publish API answers 409 with a sentence that says which.
- Unit tests must run with no IPFS daemon, no Neo4j and no wallet on disk: every outside dependency of the record service is injected, as `importMemoryFromCid` already does with `inbox` and `fetchByCid`.
- CI runs on Node 24 without ffmpeg.
- No new runtime dependency unless the builder finds one unavoidable. `tweetnacl` and `bs58` are already used for signatures.

## Approaches

1. **A separate record layer (chosen).** Publishing writes a new signed document; the local memory stays a private working copy with a pointer to its record.
2. **Freeze the memory node once published.** Block `PUT` and `DELETE`; an edit creates a new node with a `SUPERSEDES` edge. Less code, but it mixes the private graph with the public record and fights the hygiene and merge-duplicates features, which rewrite and delete nodes.
3. **A hash-chained feed per author with a head pointer peers sync from.** The strongest: withheld or forked history is detectable. Most work, and it needs a way to announce the head.

Chosen: approach 1, plus one piece of approach 3. Every record carries the CID of its author's previous record (`prev`). It costs one field now and cannot be added to immutable records later. Full feed sync and head announcement wait for Phase 4. Picked by the owner on 2026-12-11.

## The record

A record is a JSON object. Its stored form is its **canonical bytes**: UTF-8 JSON with object keys sorted, no insignificant whitespace, no `undefined` and no absent-versus-null ambiguity (every field below is always present; unused ones are `null`). Maximum size 64 KiB, so a record is always a single IPFS block.

The canonical form is RFC 8785, the JSON Canonicalization Scheme: object keys sorted by their UTF-16 code units at every depth, numbers in the ECMAScript serialisation (`0.1`, `1e-7`), strings escaped as `JSON.stringify` escapes them (`\"` and `\\`; `\b`, `\f`, `\n`, `\r` and `\t`; the other characters below U+0020 as `\u00xx` in lower-case hex; everything else, U+2028 and non-BMP characters included, as raw UTF-8), and no Unicode normalisation. Every string in a record must be well-formed Unicode: a lone surrogate has no UTF-8 form, so a record carrying one fails verification and is never built. Every length limit below (text, context, tags, note) counts UTF-16 code units, as JavaScript's `length` does. Two fixture records in `tests/unit/record-format.test.js` pin the bytes, signing message and CID of format v1.

| Field | Type | Meaning |
|-------|------|---------|
| `type` | `"void-record"` | Fixed |
| `v` | `1` | Format version |
| `kind` | `publish`, `patch`, `annotate`, `invalidate` | What this record does |
| `author` | base58 Ed25519 public key, not a small-order point | The wallet that signed it |
| `createdAt` | UTC string, exactly `YYYY-MM-DDTHH:mm:ss.sssZ` | When it was signed |
| `prev` | CID or `null` | The author's previous record of any kind; `null` for their first |
| `root` | CID or `null` | The `publish` record this one belongs to; `null` on a `publish` |
| `target` | CID or `null` | The record this one acts on; `null` on a `publish` |
| `memory` | object or `null` | The memory snapshot; present on `publish` and `patch` |
| `note` | string or `null` | Up to 2,000 characters; required on `annotate`, optional reason on `invalidate` and `patch` |
| `sig` | base58 signature | See below |

A CID field (`prev`, `root`, `target`) is a CID version 1, raw codec, sha2-256, in lower-case base32 with the `b` prefix: 59 characters matching `^bafkrei[a-h][a-z2-7]{50}[aeimquy4]$` (the unused trailing bits are zero). `createdAt` and `memory.timestamp` are exactly the form `toISOString` gives for years 0000 to 9999 (`YYYY-MM-DDTHH:mm:ss.sssZ`, three fractional digits, no expanded or negative years). A memory timestamp is converted to that form only from a full ISO 8601 date-time with `Z` or an offset; anything else is refused, so no machine time zone decides the signed time. The author key must not be one of the 14 encodings of the eight small-order Ed25519 points (the list libsodium blocks), because such a key lets a forged signature verify for any message.

`memory` holds exactly: `text`, `context`, `category`, `tags` (unique, sorted), `importance`, `stage`, `timestamp`. Their bounds are part of format v1 and equal what the memory inbox accepts today (`server/services/memory-inbox.js`), so an imported record is never clipped or normalised and its digest always matches: text 1 to 4,000 characters, context up to 1,000, at most 20 tags of at most 50 characters, importance 0 to 1, stage 1 to 5 or `null`, category matching the inbox's category pattern. The record service takes these limits from the inbox module, not from copies. `tags` are unique and sorted in UTF-16 code-unit order (JavaScript's default string sort, so a non-BMP character, stored as a surrogate pair, sorts before U+E000 to U+FFFF); a snapshot whose tags are unsorted or repeat fails verification. Publishing a memory outside them is refused with a message naming the field; a received record outside them fails verification.

**Signature.** `sig` is the author's Ed25519 signature over the string `void-record:v1:` followed by the SHA-256 hex digest of the canonical bytes of the record without `sig`. The prefix keeps the signature from meaning anything elsewhere, as `void-federation-item:` does for exports. The signature must be exactly 64 bytes and its S value (the last 32 bytes, little-endian) must be below the Ed25519 group order, so one signed record has one byte form; a record with any other encoding fails verification.

**Identity.** A record's id is the CID of its canonical bytes (with `sig`): CID version 1, raw codec, SHA-256, lower-case base32. For a single raw block that is a fixed prefix plus the SHA-256 digest, so the record service computes it in-process, with no daemon and no CID library. Unit tests pin fixture records to their expected CIDs. When a record is added to the local IPFS node (CID version 1, raw leaves), the CID the node returns must equal the computed one; if it does not, the operation fails loudly and nothing is logged as published.

**Verification**, the same for every record wherever it came from, in this order:

1. size at most 64 KiB;
2. parses as JSON, has exactly the fields above with the right types, and its `kind` has the fields its kind requires;
3. re-serialising it canonically gives the received bytes exactly;
4. `sig` verifies against `author`;
5. the CID computed from the bytes equals the CID that was asked for. Bytes are added to this server's IPFS node only after all five checks pass.

**Who may do what to a record:**

- `patch` and `invalidate` count only when their `author` equals the author of their `root`. Anyone else's are rejected at verification.
- `annotate` may be written by anyone about any record. It is always displayed with its own author.
- A `patch` targets the record it replaces: the root or an earlier patch of the same root.
- An `invalidate` targets the root and withdraws the whole lineage. It is final: later patches of that root are rejected. A patch is "after" the withdrawal when its `createdAt` is later than the withdrawal's, or when it reaches the withdrawal, or any other withdrawal of the root by its author, through `prev` links; the lineage resolver rejects it. To say something new, publish a new record.

**Current version of a lineage.** Start at the root and follow author patches. If two or more accepted patches target the current record (the author published from two machines), first drop every one of them that another of them reaches by following `prev` links (a bounded walk through the records held), because it was signed earlier in the author's chain; of those left, the latest `createdAt` wins, then the larger CID as text. The order in which the records arrive never changes the result. The losing patches stay in history. A lineage with an author `invalidate` is shown as withdrawn, with its history intact.

## Storage

The record store is files, not Neo4j, so it is append-only by construction, is copied by snapshot backups as part of `data/`, and survives a Neo4j restore:

- `data/federation/records/objects/<cid>.json`: the canonical bytes of every record this server holds, its own and mirrored. Written once with the atomic writer; never rewritten. A file that is missing while its log line is there is written again from bytes that verify to its CID (the same record), and the log line stays as it is.
- `data/federation/records/log.jsonl`: one line per event, appended only: `{ at, event, cid, kind, author, root, target, origin }`, where `event` is `created`, `received` or `dropped`, and `origin` is `own`, `peer:<server id>` for a record received from a peer, or `cid-import`.
- An in-memory index (by CID, by root, by author) rebuilt from the log at startup.

Dropping a mirrored record (below) deletes its object file and unpins it, and appends a `dropped` line. An `own` record has no drop path anywhere in the code.

The memory node in Neo4j gains pointers only: `recordRoot`, `recordHead` (the current version's CID), `recordAuthor`, `recordHash` (a digest of the snapshot fields), `recordContentHash` (the same digest without the timestamp, used to detect drift) and `recordWithdrawnAt`. These are set on publish, patch, withdraw, and on approval of an imported record. The record store is the truth and the pointers are a convenience: every record action also works from the record alone (see "Acting on a record without its memory").

"Edited since publishing" compares `recordContentHash` with the memory's current content and ignores the timestamp, because a graph export and restore keeps whole seconds only and would mark every restored memory as edited. A memory published before `recordContentHash` existed is compared by `recordHash`, timestamp included. The pointers are set on publish and patch and name the version the memory last matched; withdraw sets only `recordWithdrawnAt`.

A memory is **own** when it has a record and is not imported, and **imported** when its source is `record`. Own memories get the publishing actions. An imported memory is recognised by its `record` source label, not by comparing wallets. Imported memories show "From a record by <author>", with History and Annotate only: no drift badge, no patch, no withdraw, and no "publish as my own" in this version (an owner who disagrees annotates). The inbox still lets the owner edit text, category and scope when approving an import; the pointers are kept either way, and scope does not matter for an imported memory because it is never published from here.

## Local behaviour

**Publish.** Owner action on a `shared` memory that has no record. The service builds the record, signs it with the default signing wallet (the one exports use), writes the object file, adds and pins it on the local IPFS node, appends to the log, sets the pointers, and writes an audit entry (ids only). The confirm dialog says the record is permanent.

**Edit after publishing.** `PUT /api/memories/:id` is unchanged. When the snapshot fields of a published memory no longer match `recordContentHash` (the timestamp is ignored), the memory is shown as "edited since publishing" and offers **Publish patch**, which writes a `patch` targeting the current head.

**Delete after publishing.** `DELETE /api/memories/:id` still deletes the local memory. The record stays in the store and stays pinned. The confirm dialog for a published memory says so.

**Withdraw.** Writes an `invalidate` with an optional reason. The local memory stays; it is marked withdrawn.

**No longer shared.** If a published own memory is moved out of the `shared` scope, the record stays public (it cannot be recalled) and the memory shows "no longer shared; its record remains public". Publish patch is refused until the memory is shared again; Withdraw still works.

**Acting on a record without its memory.** Deleting, merging duplicates or restoring Neo4j can remove the node that held the pointers. The Records tab therefore lists own lineages from the record store with their own actions: Patch (an editor seeded from the current version), Withdraw, Annotate, and Restore to graph, which creates a shared memory from the current version and sets its pointers.

**Annotate.** Writes an `annotate` on any record this server holds, own or mirrored.

**Unpinning.** `unpinMemory`, `DELETE /api/ipfs/pin/:cid` and the Pinata unpin refuse a CID that is an `own` record, with a message that says why. The refusal is in the IPFS service's `unpin` and `unpinFromPinata`, so no caller can skip it, and it compares SHA-256 digests, not strings: the same block named in another multibase, as CID version 0 or with another codec is refused too. An unpin takes only one CID token that the server can decode; anything else is refused with 400 before any request. Publishing a record to Pinata is not offered in this version: the existing Pinata path downloads and re-uploads the content, and Pinata then assigns its own CID, which would not be the record's. Pinning a record on a remote service by its CID is a follow-up (issue #281).

**Existing pins.** A memory with an `ipfsCid` and no record is shown as a "legacy pin" and keeps working, unpin included. The owner can publish it as a record; nothing does so automatically, because publishing is an owner act that signs with their wallet.

## Receiving records

**Import by CID** (`POST /api/federation/records/import/:cid`, owner). Fetch the bytes through the local IPFS node, verify, then fetch and verify what the record depends on (its root and target). At most 50 records are fetched for one import; records already held are not counted. The import needs Neo4j (503 when it is not connected) and imports run one at a time. Then, by kind:

- `publish`: propose to the memory inbox with `source: { cid, author }` and a reason naming the author. On approval the new memory gets the record pointers.
- `patch`: if this server holds a memory imported from that root, propose the change to the inbox as an edit of that memory, showing old and new text and each of context, category, tags and importance that changes; otherwise treat the lineage's current version as a `publish`. A correction is refused while another version of the same record is waiting in the inbox, and approving an item is refused when its record has since been withdrawn, its version is no longer accepted, or (for an item that is not a correction) a memory was already imported from the record.
- `invalidate`: never deletes anything. If this server holds a memory from that root, mark it withdrawn and raise a notification with the author's reason, once: a withdrawal imported again does not notify again.
- `annotate`: stored and shown in the record's history.

The inbox gets a new kind, `record`, labelled as an untrusted source exactly like `federation` and `marketplace`, so imported text reaches models only as untrusted data. The review shows the text and category (both editable) and, read-only, the context, tags and importance. A proposed timestamp later than the version's `createdAt` or than now becomes the earlier of the two. Publishing or patching a memory with the `record` source is refused (409), with or without its record pointers.

The old `POST /api/federation/ipfs/import/:cid` keeps accepting the old pin format; its inbox reason now says the content is unsigned.

**Mirroring** is how records gain redundancy. It stores and pins other authors' records without importing them into the graph.

- Peer routes, behind the same trust gate as memory export (`verified` and `trusted` peers):
  - `GET /api/federation/records/head` returns `{ success: true, heads: [{ author, head, count }] }`, one entry per author of this server's own records;
  - `GET /api/federation/records/:cid` returns the canonical bytes of an `own` record. This is the fallback for peers whose IPFS nodes cannot reach each other.
- A scheduler job, `federation-record-mirror`, every 6 hours by default. For each peer the owner has chosen to mirror, it asks for the head, then walks `prev` links until it reaches a record it already holds, verifying and storing each record. Bytes come from IPFS first, then from the peer route.
- Which peers: `trusted` peers by default; a setting widens it to `verified`, or turns mirroring off. `blocked` peers and blocked authors are never mirrored.
- Limits, all settings with these defaults: 256 MiB total for mirrored records, 500 records per peer per run, 30 seconds per fetch. When the budget is full the job stops and raises one notification.
- **Mirrored records that concern a memory this server already imported do act**, because otherwise a withdrawn or corrected memory would keep being used as current until the owner happened to look. For a root this server holds an imported memory of: a mirrored author `invalidate` marks the memory withdrawn and raises a notification; a mirrored author `patch` is proposed to the inbox as an edit. Nothing is deleted and no text changes without the owner's approval. A withdrawn imported memory is left out of recall (chat context and the MCP memory tools) and shown as withdrawn on the Memories page, where **Keep anyway** records a kept mark (`recordKeptAt`) locally and leaves the withdrawn mark; the row then reads "Withdrawn by its author · kept". Decided by the owner on 2026-12-11, over the alternative of notifying only.
- A mirrored `publish` is not proposed to the inbox automatically. The Records view offers **Review** on a mirrored record, which runs the import path above. A setting can propose records from `trusted` peers automatically; it is off by default.
- **Drop**: the owner can drop one mirrored record or everything from one author, and block an author so their records are refused from then on.

## What the owner sees

Memories page, on a shared memory:

```
[ Published ]  bafkrei…x3q   v2 of 2   · 1 note        [History] [Publish patch] [Withdraw]
[ Edited since publishing ]                            [Publish patch]
[ Withdrawn 2026-12-14: "superseded by new evidence" ] [History]
[ Legacy pin ]                                         [Publish as record] [Unpin]
```

History is a drawer listing the lineage oldest first: each record's kind, date, author (shortened key, "you" for the owner's wallet), CID with a copy button, the note, and for a patch a diff against the version it replaced, using the existing `DiffViewer`.

Federation page, a new **Records** tab: own records (count, latest, a list); mirrored records by author with storage used against the budget, last mirror run and its result per peer, and the Review, Drop and Block actions; the mirror settings.

## Documentation and decisions

- A new ADR, `docs/decisions/0014-published-memory-records.md`: the record layer, why files and not Neo4j, the authority rules, and the honest limit on permanence.
- `docs/FEDERATION.md` gains "Published records"; `docs/MEMORIES.md`, `docs/DATA.md`, `docs/SECURITY.md` and the PRD's capability table and "must not" list are updated ("must not alter or delete a published record").
- `PLAN.md` was retired in favour of GitHub issues (ADR 0013), so the two tracks are issue labels and roadmap issues, not sections of a file. The **network track** follows the manifesto's phases (the manifesto is published on the project site, not in this repository): 1 local void servers; 2 immutable storage (content-addressed permanence, redundant storage, cross-instance synchronisation), which is this work; 3 token economics (burn to publish, burns for patches and invalidations); 4 governance (a canonical set of records, selective subscription). The **platform track** keeps the current Phase 3 to 6 content (AI, plugins, UI, media) under their existing headings, renumbered so the two tracks cannot be confused.

## Delivery

Four pull requests, each shippable alone:

1. **Record core.** Canonical form, sign and verify, the file store and log, publish, the unpin refusals, the record pointers on memories, the Published and Legacy pin badges. Unit tests with fixture records and expected CIDs.
2. **Patch, annotate, withdraw.** The three other kinds, authority rules, lineage resolution, drift detection, the History drawer and its actions.
3. **Receiving**, delivered in two parts. 3a: import by CID with the `record` inbox kind. 3b: the two peer routes, the mirror job and its settings, drop and block, and the Records tab. Restore to graph is not built yet.
4. **Docs.** The ADR and the doc updates (issue #283), plus a two-server test under `tests/unit/`: two record services with separate throwaway data roots, a shared in-memory block store standing in for IPFS and fake graphs, covering publish, patch, mirror, import on the second, and withdraw. The nightly API E2E job runs a lite-mode server with no Neo4j or IPFS, so it is not extended.

## Left to the builder

- Module layout under `server/services/federation/` and route files; names of functions and settings keys.
- How the canonical serialiser is written, provided the fixture tests pin its output.
- The exact IPFS add options that give CID v1 with raw leaves on the Kubo version in `docker-compose.yml`, and whether `pinBuffer` grows an options argument or the record service calls `ipfsRequest` itself.
- Whether blocked authors live in the record settings file or beside peer blocks.
- Visual details of the badges, drawer and tab within `docs/UX.md` and `docs/THEME.md`.

## Calls made by the designer, not the owner

These were not discussed; each is open to correction.

- Only the root's author can patch or withdraw; anyone can annotate.
- Withdrawal is final for a lineage.
- Records are stored as files with Neo4j holding pointers only.
- Deleting a published local memory is allowed and leaves the record in place.
- Existing pins are never converted automatically.
- Mirroring defaults: `trusted` peers only, 256 MiB, every 6 hours, no automatic inbox proposals.
- Owners can drop and block other authors' records but have no in-app way to drop their own.
- A 64 KiB record limit and a 2,000 character note limit; memory field limits equal to the inbox's.
- Imported memories cannot be republished as the owner's own in this version.
- No Pinata publishing for records in this version.
- Own records can be patched, withdrawn and restored from the Records tab when their memory is gone.
- Open work is tracked as GitHub issues; `PLAN.md` was retired (ADR 0013).
