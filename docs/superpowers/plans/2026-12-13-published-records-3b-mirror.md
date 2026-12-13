# Published Records 3b: Mirroring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A server stores and pins the published records of peers its owner chose to mirror, on a schedule and within a storage budget, and the owner can see, review, drop and block them from a Records tab on the Federation page.

**Architecture:** A new `record-mirror.js` service owns the mirror settings, the blocked authors and the per-peer run state in one JSON file outside the append-only records directory. A scheduler job asks each chosen peer for the heads of its own records, walks `prev` links back to a record already held, verifies each record and stores it with origin `peer:<serverId>`. Two peer routes serve the heads and the bytes of own records. Stored patches and withdrawals that concern an imported memory go through the importer's existing by-kind path. The record store gains a `dropped` event.

**Tech Stack:** Node (CommonJS, `node:test`), Express, the existing scheduler, `peerRequest`, `ipfs-service`, React with the `components/ui` kit.

**Spec:** `docs/superpowers/specs/2026-12-11-published-memory-records-design.md` ("Receiving records" › Mirroring, "Storage", "What the owner sees"). This plan builds delivery item 3b **without** Restore to graph, the patch editor for a record with no memory, and the automatic inbox proposal setting; those stay in `PLAN.md`.

## Global Constraints

- House rules: no hardcoded colors, no `window.alert` (use `toast`), no try/catch where avoidable, functional components, all user data under `./data/`, no shell strings.
- One changelog fragment for the whole change: `.changelog/published-records-mirror.md`, section `Added`. Never edit `CHANGELOG.md`.
- Record format v1 is frozen. `record-format.js` is not changed.
- `data/federation/records/` holds only `objects/` and `log.jsonl` (a snapshot restore treats every file there as append-only). Mirror settings and state live in `data/federation/record-mirror.json`.
- An `own` record has no drop path: `store.drop` refuses any origin that does not start with `peer:`.
- Mirroring never writes to the graph and never proposes a `publish` to the inbox. It acts only on a `patch` or `invalidate` by the root's author whose root has an imported memory on this server, and then only through the importer's existing path (inbox edit, or withdrawn mark plus one notification).
- Peer routes use `requireFederationRole('peer')` then `requirePeerTrustLevel(['verified', 'trusted'])`, as memory export does. Owner routes use `requireFederationRole('admin')`.
- Defaults, exact values: mode `trusted` (others: `verified`, `off`); budget 256 MiB (`268435456` bytes); 500 records per peer per run; 30 000 ms per fetch; job interval 6 hours (`21600000` ms); job id `federation-record-mirror`, `feature: 'federation'`.
- Setting bounds: `maxBytes` 1 MiB to 16 GiB; `maxPerPeer` 1 to 5000; `fetchTimeoutMs` 1000 to 120000. Integers only; anything else is 400.
- A record is at most 65 536 bytes; every fetch is capped at that.
- Audit entries and logs carry ids, counts and byte totals only: never memory text or note text.
- Every new route has a header comment line in `server/routes/federation/records.js`, and `docs/FEDERATION.md`'s access table is regenerated with `node scripts/federation-access-table.js --write`.
- Run before every commit: `npm run test:unit`, `npm run lint:server`, `node scripts/leak-check.js`; for client changes also `npm run lint --prefix client` and `npm run build --prefix client`.
- Never run anything against a real `data/` directory, the real graph, wallet or IPFS node. Tests write only to temp dirs.

## Review Focus

1. **A peer that lies.** A head answer naming a CID whose bytes do not verify, whose author differs from the chain's author, or whose `prev` chain loops: the walk for that author stops with an error, nothing unverified is stored, other peers still run. (Task 3)
2. **Dropped records coming back.** A record the owner dropped is not fetched again by the next mirror run, and the walk stops there. A deliberate import by CID still works and clears the dropped mark. (Tasks 1, 3)
3. **A walk cut by the per-peer limit.** The records older than the cut are fetched on later runs (resume point), not skipped forever because the head is now held. (Task 3)
4. **Budget full.** The run stops before storing the record that would exceed the budget, raises one notification, and does not notify again on the next run while still full. (Task 3)
5. **Peers whose IPFS nodes cannot reach each other.** After the first failed IPFS fetch for a peer in a run, the rest of that peer's records come from the peer route, so a run does not spend 30 s per record. Bytes from the peer route are verified against the CID exactly like bytes from IPFS. (Task 3)

---

### Task 1: Store: drop, dropped marks, sizes, own heads

**Files:**
- Modify: `server/services/federation/records/record-store.js`
- Test: `tests/unit/record-store.test.js`

**Interfaces:**
- Produces (all async, on the store object):
  - `drop(cid) → { dropped: true, bytes }`: only for an entry whose origin starts with `peer:`; otherwise throws an `Error` with `code: 'RECORD_NOT_DROPPABLE'`; a CID not held throws `code: 'RECORD_NOT_HELD'`. Deletes the object file (a missing file is fine), appends `{ at, event: 'dropped', cid, kind, author, root, target, origin }` to the log, removes the entry from the index and from the author's head.
  - `wasDropped(cid) → boolean`: true while the latest log event for the CID is `dropped`.
  - `list({ origin?, originPrefix?, author?, root? })`: adds `originPrefix`.
  - `usage({ originPrefix }) → { count, bytes }`: sizes are the object file sizes, cached per CID after the first stat, kept current by `add` and `drop`. A missing file counts 0 bytes.
  - `ownHeads() → [{ author, head, count }]`: one item per author of `own` records. `head` is the own record by that author that no other own record by that author names as `prev`; when several qualify, the one latest in the index. `prev` is read from the object file; an unreadable file is skipped.
- `add` for a CID whose latest event is `dropped` stores it again (a `received` or `created` line) and clears the mark.
- `readLog` applies events per CID in time order (ties keep file order): the last event decides whether the CID is held or dropped. A restore merge that reorders lines must give the same result.

- [ ] **Step 1: Write failing tests** in `tests/unit/record-store.test.js`: `drop` of a peer record removes the file, `has` is false, `wasDropped` true, and a reloaded store (new instance, same dir) agrees; `drop` of an `own` and of a `cid-import` record throws `RECORD_NOT_DROPPABLE` and leaves the file; `drop` of an unknown CID throws `RECORD_NOT_HELD`; `add` after `drop` holds it again and `wasDropped` is false after reload; a log whose `dropped` line is written before its `received` line but has the later `at` still loads as dropped; `usage({ originPrefix: 'peer:' })` equals the summed byte lengths and falls after a drop; `ownHeads` returns the tail of a three-record own chain with `count: 3`, and two items for two own authors.
- [ ] **Step 2: Run** `node --test tests/unit/record-store.test.js`; expect the new tests to fail.
- [ ] **Step 3: Implement** the methods above. `drop` runs in the same serial queue as `add`.
- [ ] **Step 4: Run** the file again, then `npm run test:unit`; expect all pass.
- [ ] **Step 5: Commit** `feat(records): drop mirrored records; sizes and own heads in the store`.

### Task 2: Peer routes for heads and bytes

**Files:**
- Modify: `server/routes/federation/records.js`, `server/services/federation/records/record-service.js`
- Modify (generated): `docs/FEDERATION.md` access table
- Test: `tests/unit/record-routes.test.js`, `tests/unit/federation-route-access.test.js` (if it lists routes)

**Interfaces:**
- Consumes: `store.ownHeads()`, `store.get(cid)`, `store.isOwn(cid)`.
- Produces:
  - Service: `ownHeads() → [{ author, head, count }]`; `ownBytes(cid) → Buffer | null` (null unless the CID is an `own` record with a readable file).
  - `GET /api/federation/records/head` → `200 { success: true, heads: [{ author, head, count }] }`. (The spec's single `{ author, head, count }` becomes a list, because one server can have own records by more than one wallet.)
  - `GET /api/federation/records/:cid` → `200` with the canonical bytes, `Content-Type: application/json`, `Cache-Control: no-store`; `404 { success: false, error: 'Record not found' }` for anything that is not a record CID (`isRecordCid`) or not an own record. Declared after every other `/records/...` GET route so `status`, `own`, `head`, `mirror` and `mirrored` never reach it.
  - Both: `requireFederationRole('peer')`, `requirePeerTrustLevel(['verified', 'trusted'])`. No audit entry (read-only, peer traffic).

- [ ] **Step 1: Write failing route tests**: an admin caller gets the heads; a `peer` role caller with the trust gate faked to pass gets them; the bytes route returns exactly the stored bytes for an own record, 404 for a `cid-import` record, for a peer-origin record and for `status`-like non-CIDs; `GET /records/status` and `/records/own` still answer as before.
- [ ] **Step 2: Run** `node --test tests/unit/record-routes.test.js`; expect failures.
- [ ] **Step 3: Implement**, add the two header comment lines, run `node scripts/federation-access-table.js --write`.
- [ ] **Step 4: Run** `npm run test:unit`; expect all pass (access-table and route-docs tests included).
- [ ] **Step 5: Commit** `feat(records): peer routes for own record heads and bytes`.

### Task 3: Mirror service and scheduler job

**Files:**
- Create: `server/services/federation/records/record-mirror.js`
- Modify: `server/index.js` (register the job where federation starts; add the module to the shutdown list beside `peer-service`), `server/services/federation/records/record-import.js` (Task 4 changes the importer; this task only calls `importer.applyMirrored`, injected, so it can be a stub here)
- Test: `tests/unit/record-mirror.test.js`; update `tests/unit/federation-feature.test.js` and `tests/unit/service-stop.test.js` job lists

**Interfaces:**
- Consumes: store methods from Task 1; `peerRequest(endpoint, path, { signedBy, audience, timeout, maxBytes, json })`; `ipfs.getBlock(cid, { timeout })`, `ipfs.pinCid(cid)`, `ipfs.addRecord(bytes, cid)` (add and pin as CID v1 raw, returns the CID); `verifyRecord`, `isRecordCid`; `peerOrigin(serverId)`; `notify`; `features.isEnabled`.
- Produces `createRecordMirror({ store, ipfs, peers, fetchPeer, applyMirrored, notify, features, file = dataPath('federation', 'record-mirror.json'), now })` returning:
  - `getSettings() → { mode, maxBytes, maxPerPeer, fetchTimeoutMs }` (defaults from Global Constraints).
  - `updateSettings(patch)`: validates each given key against the bounds; unknown keys and bad values throw `HttpError(400, …)` naming the key.
  - `blockedAuthors() → string[]`, `isBlocked(author)`, `blockAuthor(author)`, `unblockAuthor(author)`. An author must be a base58 string of 32 to 44 characters, else 400. At most 1000 blocked authors (409 beyond).
  - `runOnce({ signal } = {}) → { peers: [{ serverId, result: 'ok' | 'error' | 'skipped', stored, acted, error? }], stored, stoppedForBudget }`.
  - `status() → { settings, usage: { count, bytes }, blockedAuthors, peers: [{ serverId, name, trustLevel, lastRun, result, stored, error }] }` where `peers` are the peers the current mode selects, joined with saved run state.
  - `dropRecord(cid) → { cid, bytes, unpinned }` and `dropAuthor(author) → { count, bytes }` (every peer-origin record by that author). Each unpins first (`ipfs.unpin`; a failure gives `unpinned: false` and does not stop the drop), then `store.drop`.
  - `start()` / `stop()`: register and unregister the scheduler job (`id: 'federation-record-mirror'`, `name: 'Mirror peers\' published records'`, `owner: 'core'`, `feature: 'federation'`, `schedule: { type: 'interval', everyMs: 21600000 }`, `run: (ctx) => runOnce({ signal: ctx.signal })`).
  - `getRecordMirror()` shared instance with real dependencies, and a module-level `stop`.
- State file shape: `{ settings, blockedAuthors: [], peers: { [serverId]: { lastRun, result, stored, error, resume: { [author]: cid } } }, budgetNotified: false }`, written with `updateJson`.

**Run rules (`runOnce`):**
- Mode `off`, or the `ipfs` feature off: return with every selected peer `skipped` and a reason; store nothing.
- Peers: mode `trusted` → trust level `trusted`; mode `verified` → `verified` and `trusted`. Never `blocked`. A relay-only peer is `skipped` ("no direct address").
- Per peer: `GET /api/federation/records/head` signed, timeout `fetchTimeoutMs`. Accept at most 8 heads; ignore heads whose author is blocked or whose `head` is not a record CID.
- Per head, walk: start at the saved resume CID for that author if there is one and it is not held, then at `head`. For each CID: stop the walk when it is held (`store.has`) or `wasDropped`; fetch bytes (IPFS with `fetchTimeoutMs`; on the first IPFS failure for this peer in this run, switch that peer to `GET /api/federation/records/<cid>` with `json: false`, `maxBytes: 65536`, for the rest of the run); `verifyRecord(bytes, cid)`; the record's author must equal the head's author; a CID seen earlier in the same walk is a loop. Any failure ends that author's walk and is recorded as the peer's `error` (first one wins); nothing is stored for the failing CID.
- Before storing: if `usage({ originPrefix: 'peer:' }).bytes + bytes.length > maxBytes`, stop the whole run, set `stoppedForBudget`, and notify once (`title: 'Record mirroring stopped: storage budget is full'`, `source: 'core:records'`, `dedupKey: 'record-mirror-budget'`, `link: '/federation?tab=records'`) unless `budgetNotified` is already true. `budgetNotified` goes back to false when a run finishes without hitting the budget.
- Storing: bytes from IPFS → `ipfs.pinCid(cid)`; bytes from the peer route → `ipfs.addRecord(bytes, cid)` and the returned CID must equal `cid`. Then `store.add({ cid, bytes, origin: peerOrigin(serverId) })`. A pin or add failure ends the peer's run with that error.
- Count: after `maxPerPeer` stored records for a peer, save `resume[author] = <the next prev>` and stop that peer. When a walk ends at a held or dropped record or at `prev: null`, clear `resume[author]`.
- After a peer's walks: for each stored CID, oldest first, `await applyMirrored(cid)`; count answers whose `outcome` is not `ignored` in `acted`. A rejection is logged (ids only) and does not fail the peer.
- `signal.aborted` is checked before every fetch; an aborted run saves state and returns.
- One log line per peer: `🪞 Mirror <serverId>: <stored> stored, <acted> acted[, error: …]`.

- [ ] **Step 1: Write failing tests** in `tests/unit/record-mirror.test.js` with a temp store, signed fixture records (as `tests/unit/record-import.test.js` builds them), a fake `fetchPeer(peer, path, opts)` and fake ipfs. Cover: a three-record chain is stored oldest-reachable with origin `peer:<id>` and pinned; a second run stores nothing and fetches only the head answer; each Review Focus item (1 to 5) as its own test; a blocked author's head is ignored; mode `off` and `ipfs` off skip; a `verified` peer is mirrored only in mode `verified`; `dropRecord` unpins then drops, and `unpinned: false` when unpin rejects; `dropAuthor` leaves `own` and `cid-import` records by that author; `updateSettings` bounds; `applyMirrored` is called oldest first and a rejection does not fail the run; an aborted signal stops before the next fetch.
- [ ] **Step 2: Run** `node --test tests/unit/record-mirror.test.js`; expect failures.
- [ ] **Step 3: Implement** `record-mirror.js`. `fetchPeer` in the shared instance wraps `peerRequest` with `signedBy: getFederationService()` and `audience: peer.serverId`.
- [ ] **Step 4: Wire** `start()` beside the other federation jobs and `stop` in the shutdown list; update the two job-list tests.
- [ ] **Step 5: Run** `npm run test:unit` and `npm run lint:server`; expect all pass.
- [ ] **Step 6: Commit** `feat(records): mirror job for peers' published records`.

### Task 4: Mirrored records act on imported memories; blocked authors refuse imports

**Files:**
- Modify: `server/services/federation/records/record-import.js`
- Test: `tests/unit/record-import.test.js`

**Interfaces:**
- Consumes: `isBlocked(author)` injected as `createRecordImporter({ …, isBlocked = () => false })`; the shared instance passes `getRecordMirror().isBlocked`.
- Produces:
  - `importer.applyMirrored(cid) → { cid, outcome: 'ignored' | 'edit-held' | 'withdrawn' | 'stored', … }`, through the same serial queue as `importByCid`. It never fetches: the record must be held. `ignored` when: the graph is unavailable; the record is not a `patch` or `invalidate`; its root lineage is unreadable; the record is rejected in its lineage; the root is own; or no memory was imported from the root. Otherwise it runs the same code as `importOne` after its fetch step (extract that part into one function both call), so the owner sees the same inbox edit or the same single withdrawal notification.
  - `importByCid` throws `HttpError(409, 'This author is blocked on this server')` when the fetched record's author, or its root's author, is blocked; nothing is pinned or stored.

- [ ] **Step 1: Write failing tests**: a held mirrored patch by the root author of an imported memory gives `edit-held` with the same inbox item shape as an imported patch; a held mirrored withdrawal marks the memory and notifies once, and a second `applyMirrored` does not notify again; a mirrored `publish`, an annotation, a patch with no imported memory, and a patch by another author all give `ignored` and create no inbox item; `applyMirrored` with the graph down gives `ignored`; an import of a blocked author's record is 409 with no pin and no store entry.
- [ ] **Step 2: Run** `node --test tests/unit/record-import.test.js`; expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:unit`; expect all pass.
- [ ] **Step 5: Commit** `feat(records): mirrored corrections and withdrawals reach imported memories`.

### Task 5: Owner routes

**Files:**
- Modify: `server/routes/federation/records.js`; regenerate the access table
- Test: `tests/unit/record-routes.test.js`

**Interfaces (all `requireFederationRole('admin')`):**
- `GET /api/federation/records/mirror` → `{ success: true, ...mirror.status(), own: { count, latest }, authors: [{ author, count, bytes, blocked }] }`. `authors` groups peer-origin records by author, largest first, at most 200; `own.latest` is the `at` of the newest own record or null.
- `PUT /api/federation/records/mirror/settings`, body any of `{ mode, maxBytes, maxPerPeer, fetchTimeoutMs }` → `{ success: true, settings }`; audit `federation.record.mirror.settings` with the new settings.
- `GET /api/federation/records/mirrored?author=<author>` → `{ success: true, count, records: [{ cid, kind, author, root, target, origin, at }] }`, newest first, at most 500; `author` optional.
- `POST /api/federation/records/drop/:cid` → `{ success: true, cid, bytes, unpinned }`; 404 when not held, 409 when not a mirrored record ("Only a mirrored record can be dropped"); audit `federation.record.drop` `{ bytes, unpinned }`.
- `POST /api/federation/records/drop-author/:author` → `{ success: true, count, bytes }`; audit `federation.record.drop-author` `{ count, bytes }`.
- `POST /api/federation/records/block/:author` → `{ success: true, blockedAuthors }`; `DELETE` the same path unblocks; audit `federation.record.block` / `federation.record.unblock`.
- Run now uses the existing `POST /api/jobs/federation-record-mirror/run`; no new route.

- [ ] **Step 1: Write failing route tests** for each route: happy path, the 400/404/409 cases above, a `peer` role caller gets 403, and each audit call's action and detail.
- [ ] **Step 2: Run** the route test file; expect failures.
- [ ] **Step 3: Implement**, add header comment lines, regenerate the access table.
- [ ] **Step 4: Run** `npm run test:unit` and `npm run lint:server`; expect all pass.
- [ ] **Step 5: Commit** `feat(records): owner routes for mirror status, settings, drop and block`.

### Task 6: Records tab on the Federation page

**Files:**
- Modify: `client/src/pages/FederationPage.jsx` (wrap the current content in `Tabs` with `urlParam="tab"`: `network` first with label "Network", then `records` with label "Records")
- Create: `client/src/components/federation/RecordsPanel.jsx`, `client/src/components/federation/recordsView.js`
- Test: `tests/unit/client-records-view.test.js`

**Interfaces:**
- Consumes: the Task 5 routes, `GET /api/federation/records/own`, `POST /api/federation/records/import/:cid`, `GET /api/jobs` and `POST /api/jobs/federation-record-mirror/run`.
- Produces in `recordsView.js` (pure, unit tested): `formatBytes(n)` (`0 B`, `1.5 KiB`, `256 MiB`); `budgetUse({ bytes }, maxBytes) → { fraction, label }` with `fraction` clamped to 0..1; `peerRunLine(peer) → string` ("Never run", "OK · 12 stored · <date>", "Error: … · <date>", "Skipped: …"); `settingsProblem(draft) → string | null` using the bounds in Global Constraints.

**What it shows (three cards, `FederationCard`):**
- **Your records**: count, latest date, and the list from `/records/own` (kind, short CID with `CopyButton`, date), newest first, first 50 with "Show all".
- **Mirrored records**: `ProgressBar` of storage against the budget with the `budgetUse` label; a row per selected peer with `peerRunLine`; **Run now** (disabled while the job runs; toast on 409); a table of authors (short key, count, size, "Blocked" badge) with **View** (expands the author's records from `/records/mirrored?author=`; each record has **Review**, which posts to the import route and toasts the answer's `message`, and **Drop**), **Drop all** and **Block** / **Unblock**. Drop, Drop all and Block each go through `confirm()`; the Drop text says the record's history on this server will list it as unavailable. `EmptyState` when nothing is mirrored; `LoadError` with retry on a failed load; the federation-off state the page already has is unchanged.
- **Mirror settings**: a `CustomSelect` for mode ("Trusted peers", "Verified and trusted peers", "Off"), number inputs for budget in MiB, records per peer per run and fetch timeout in seconds, Save disabled while `settingsProblem` returns text (shown under the fields). The interval is changed in Settings › Jobs; say so in one line with a link.
- Every button and input is at least 44 px tall on a narrow screen, every `<label>` names its control, long CIDs truncate instead of widening the page at 390 px.

- [ ] **Step 1: Write failing tests** in `tests/unit/client-records-view.test.js` for the four pure functions (boundaries: 0, 1023, 1024, exactly at each setting bound, one past it, non-integers).
- [ ] **Step 2: Run** `node --test tests/unit/client-records-view.test.js`; expect failures.
- [ ] **Step 3: Implement** `recordsView.js`, then `RecordsPanel.jsx`, then the tabs.
- [ ] **Step 4: Run** `npm run test:unit`, `npm run lint --prefix client`, `npm run build --prefix client`; expect all pass.
- [ ] **Step 5: Commit** `feat(client): Records tab on the Federation page`.

### Task 7: Docs, changelog, PLAN.md

**Files:**
- Modify: `docs/FEDERATION.md` (a "Mirroring published records" section: what is mirrored, which peers, limits, the two peer routes, drop and block; correct the sentence saying record import does not use peers or trust levels so it stays true of import by CID only), `docs/MEMORIES.md` (mirrored corrections and withdrawals reaching an imported memory), `docs/DATA.md` (`data/federation/record-mirror.json`; the `dropped` log event; `peer:<server id>` origins are now written), `docs/SECURITY.md` (the peer routes and their gate, what a mirrored record can and cannot do, the audit actions), the design spec's Delivery item 3 and the head-route shape, `PLAN.md` (tick off what is built; add: Restore to graph and the patch editor for a record with no memory; automatic inbox proposal setting; a record reviewed from the mirror keeps its `peer:` origin and can still be dropped; plus anything the reviews park)
- Create: `.changelog/published-records-mirror.md`

- [ ] **Step 1: Write the docs** from the code as built, not from this plan.
- [ ] **Step 2: Run** `npm run test:unit` (docs-links guard), `npm run changelog:check`, `node scripts/leak-check.js`.
- [ ] **Step 3: Commit** `docs: mirroring published records`.
