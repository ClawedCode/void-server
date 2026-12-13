# Published Records, Part 3a: Import by CID Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner can import another author's published record by its CID: the server fetches and verifies the record and what it depends on, keeps and pins the records, and holds the memory in the review inbox. A later patch of an imported record is held as an edit, and a withdrawal marks the imported memory withdrawn and keeps it out of recall.

**Architecture:** A new importer module fetches raw blocks from the local IPFS node (capped at the record size limit), verifies them, and stores them with origin `cid-import`. It then resolves the lineage and acts by kind through the memory inbox, which gains a `record` kind (an untrusted source) and the ability to hold an edit of an existing memory. The memory API reports `imported` and `kept`; recall leaves out withdrawn imported memories. The client gains an import form in the inbox, an "edit" inbox item with a diff, and badge states for imported memories.

**Tech Stack:** Node (CommonJS, `node:test`), Express, Kubo HTTP API, Neo4j, React.

**Spec:** `docs/superpowers/specs/2026-12-11-published-memory-records-design.md` (section "Receiving records", first half, and "Storage"). The spec's delivery item 3 is split in two: this plan (3a) is import by CID; mirroring, the two peer routes, drop and block, the Records tab and "Restore to graph" are 3b and are not built here.

## Global Constraints

- Follow `AGENTS.md`, `server/AGENTS.md`, `client/AGENTS.md` and `.claude/skills/ship/SKILL.md`: no shell strings, no `window.alert`, no hardcoded colours, data only under `data/`, no try/catch where avoidable, one fragment in `.changelog/` for the whole change.
- No new runtime dependency.
- Unit tests live in `tests/unit/`, use `node:test`, and run with no IPFS daemon, no Neo4j, no wallet on disk and no network.
- **Format v1 is frozen.** The pinned fixtures in `tests/unit/record-format.test.js` must pass with their literals untouched. `verifyRecord` is not changed.
- Every record is verified with `verifyRecord(bytes, cid)` before it is stored, and a block is never read past 65,536 bytes.
- A `patch` or `invalidate` counts only when its `author` equals the author of its `root`. Anyone's `annotate` counts.
- Imported text reaches a model only as untrusted data: the memory source label `record` is in the inbox's untrusted set.
- Nothing received deletes a memory or changes its text without the owner approving an inbox item.
- No code path deletes, rewrites or unpins a record whose origin is `own`.
- Audit entries and log lines carry ids, kinds, counts and lengths only: never memory text or a note's text.
- Never start or call the running server, never call a publish, patch, withdraw, import or unpin endpoint on a live service, never send a request to the local IPFS node, never use a browser tool. Never check out another commit or branch in the worktree. Do not push.
- One implementer works in the worktree at a time. Stage files by path.
- Branch: `feat/published-records-receive`.

## Review Focus

1. **A CID that is not a record** (any other IPFS content, or a block over 64 KiB): refused with 400, nothing stored, nothing pinned, and the read stops at the cap. Tested in Task 2.
2. **A record whose root or target cannot be fetched or does not verify:** refused (502 for a fetch failure, 400 for a bad record); none of the fetched records is stored. Tested in Task 2.
3. **A patch or withdrawal signed by someone other than the root's author:** nothing is proposed and no memory is marked; the answer says the record is not accepted in its history. Tested in Task 3.
4. **The same record imported twice,** or imported while its inbox item is pending: one inbox item, no second memory; the second call says why. Tested in Task 3.
5. **A withdrawn imported memory:** absent from chat recall and MCP search until the owner chooses Keep anyway; never deleted. Tested in Task 3.

---

### Task 1: Lineage and store carry-overs

**Files:**
- Modify: `server/services/federation/records/record-lineage.js`, `server/services/federation/records/record-store.js`
- Test: `tests/unit/record-lineage.test.js`, `tests/unit/record-store.test.js`

**Interfaces:**
- Produces:
  - `resolveLineage(rootCid, items, lookup)`: same shape as today, with two new rules.
    - Items are deduped by CID first (the first one wins); a CID listed twice counts once everywhere, `rejected` included.
    - **A patch signed after the withdrawal is rejected** with reason `'signed after the withdrawal'`. The withdrawal is the earliest accepted `invalidate` (by `createdAt`, then CID). A patch is after it when its `createdAt` is later than the withdrawal's, or when it reaches the withdrawal by following `prev` (the existing bounded `reaches`). A patch that targets a rejected patch is rejected as `'targets a record outside this lineage'`, as today. The result does not depend on item order.
  - `record-store.js` exports `ORIGIN = Object.freeze({ OWN: 'own', CID_IMPORT: 'cid-import' })` and `peerOrigin(serverId) -> 'peer:<serverId>'`, which throws for a server id that is not a string matching `/^[A-Za-z0-9_.:-]{1,200}$/`.
  - `store.add` throws `Record origin is not valid` (before any write) unless `origin` is `'own'`, `'cid-import'` or a string `peerOrigin` could have produced. Existing tests that pass `'peer-1'` change to `peerOrigin('peer-1')`.

- [ ] **Step 1: Write the failing tests.** In `record-lineage.test.js`, with the file's existing helpers: (a) root, patch P1 at t1, invalidate W at t2, patch P2 at t3 targeting P1: `head` is P1, `withdrawn.cid` is W, `rejected` holds P2 with `'signed after the withdrawal'`; (b) the same four items in every order give a deep-equal result; (c) a patch with `createdAt` earlier than W but whose `prev` is W is rejected the same way; (d) a patch P3 targeting the rejected P2 is rejected as outside the lineage; (e) passing every item twice gives a result deep-equal to passing each once. In `record-store.test.js`: `add` with origin `''`, `undefined`, `'peer:'`, `'Own'`, `'peer:a b'` rejects with `/origin is not valid/` and writes no object file and no log line; `peerOrigin('own')` is `'peer:own'` and is accepted; `peerOrigin('a b')` throws.
- [ ] **Step 2: Run** `node --test tests/unit/record-lineage.test.js tests/unit/record-store.test.js`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the two rules in `resolveLineage` (work out the withdrawal before accepting patches) and the origin check in `addNow`.
- [ ] **Step 4: Run** the two files, then `node --test tests/unit/record-service.test.js tests/unit/record-routes.test.js`. Expected: all pass.
- [ ] **Step 5: Commit** `fix(records): reject patches after a withdrawal, dedupe lineage input, validate record origins`.

---

### Task 2: Fetch, verify and store a record with what it depends on

**Files:**
- Modify: `server/services/ipfs-service.js`
- Create: `server/services/federation/records/record-import.js`
- Test: `tests/unit/record-import.test.js`, `tests/unit/ipfs-read-capped.test.js`

**Interfaces:**
- Consumes: `verifyRecord`, `isCid` from `record-format.js`; `store.get/has/add`; `ORIGIN` from Task 1.
- Produces:
  - `ipfsService.readCapped(stream, maxBytes) -> Promise<Buffer>`: collects a readable stream; rejects with an error whose `code` is `'TOO_LARGE'` and destroys the stream as soon as more than `maxBytes` have arrived.
  - `ipfsService.getBlock(cid, { maxBytes = 65536, timeout = 30000 } = {}) -> Promise<Buffer>`: `POST /api/v0/block/get?arg=<cid>` on the configured API, body read with `readCapped`; rejects on a non-2xx status, a timeout or the cap. The CID is URL-encoded.
  - `ipfsService.pinCid(cid, metadata) -> Promise<void>`: `pin/add?arg=<cid>` and a registry entry (`type: 'record'`, `source: 'void-record-import'`), like `pinBuffer` writes.
  - `createRecordImporter({ store, ipfs: { getBlock, pinCid }, maxRecords = 50 })` with
    `fetchWithDependencies(cid) -> Promise<{ cid, record, root, added: string[] }>` where `root` is the CID of the lineage's root (`cid` itself for a `publish`) and `added` lists the CIDs newly stored, dependencies first.
    - `cid` must be a record CID (CID v1, raw, sha2-256, base32: use the format module's check) or `HttpError(400, 'Not a record CID')`.
    - A record already in the store is read from it, not fetched.
    - Dependencies are the record's `root` and `target` (not `prev`), followed until every one is held or fetched; more than `maxRecords` records in one import is `HttpError(400, 'This record depends on too many others')`.
    - A fetch failure is `HttpError(502, 'Could not fetch <cid> from IPFS')`; a block over the cap or one that does not verify is `HttpError(400, 'Not a valid record: <cid>')`.
    - Consistency, each `HttpError(400, ...)`: the root must be a `publish`; a dependency's root must be the same root (or the dependency is the root).
    - Only after everything is fetched, verified and consistent: pin each new record (`pinCid`; a failure is `HttpError(502, ...)`), then `store.add` each with `origin: ORIGIN.CID_IMPORT`, dependencies first. A failure before that point stores nothing.

- [ ] **Step 1: Write the failing tests.** `ipfs-read-capped.test.js`: a `Readable.from` of two 40,000-byte chunks with cap 65,536 rejects with `code === 'TOO_LARGE'` and the stream is destroyed; one 100-byte chunk resolves to equal bytes. `record-import.test.js`, with real records built by `buildRecord` and a `tweetnacl` key pair (as `record-service.test.js` does), a store in a temp dir, and an in-memory `Map` of blocks standing in for IPFS with call counters:
  - a `publish` imports: `added` is `[cid]`, `store.get(cid).origin` is `'cid-import'`, `pinCid` was called once;
  - a `patch` whose root and target are only on "IPFS" imports all three, dependencies first;
  - importing again fetches nothing and returns `added: []`;
  - a CID of other content (bytes that are not a record) is 400 and nothing is stored or pinned;
  - `getBlock` rejecting with `code: 'TOO_LARGE'` is 400; rejecting otherwise is 502; in both nothing is stored;
  - a patch whose target block is missing is 502 and the patch itself is not stored;
  - `'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'` and `'not-a-cid'` are 400 with no fetch;
  - a chain of 51 patches is 400 with nothing stored;
  - an `annotate` whose `root` field names a `patch` record is 400.
- [ ] **Step 2: Run** `node --test tests/unit/record-import.test.js tests/unit/ipfs-read-capped.test.js`. Expected: fail (module missing).
- [ ] **Step 3: Implement** `readCapped`, `getBlock`, `pinCid` and `record-import.js`.
- [ ] **Step 4: Run** the two files and `node --test tests/unit/guards/`. Expected: pass.
- [ ] **Step 5: Commit** `feat(records): fetch and verify a record and its dependencies from IPFS`.

---

### Task 3: Act on an imported record: inbox, withdrawal, recall

**Files:**
- Modify: `server/services/memory-inbox.js`, `server/services/memory-service.js`, `server/services/memory-query-service.js`, `server/services/mcp/memory-tools.js`, `server/services/federation/records/record-service.js`, `server/services/federation/records/record-import.js`
- Test: `tests/unit/memory-inbox.test.js`, `tests/unit/record-import.test.js`, `tests/unit/record-service.test.js`, `tests/unit/memory-record-pointers.test.js`, `tests/unit/memory-query-service.test.js`, `tests/unit/mcp-memory-tools.test.js`

**Interfaces:**
- Consumes: `fetchWithDependencies` (Task 2), `resolveLineage` rules (Task 1).
- Produces:
  - **Inbox.** `KINDS` gains `'record'`; its memory source label is `'record'` and it is in the untrusted set. `SOURCE_FIELDS` gains `root`, `author`, `memoryId`. A proposal may carry `previous: { text }` (clipped like text) which is kept on the item. `createMemoryInbox` takes a new dep `updateMemory(id, data)`. On approve of an item whose `source.memoryId` is set: if that memory no longer exists, `HttpError(409, 'The memory this change applies to no longer exists')` and the item stays; otherwise `updateMemory(memoryId, { content: { text, context }, category, tags, importance, stage })` is called instead of `createMemory` (owner edits to text and category apply; a scope edit is refused with 400 for these items), then the kind's `afterCreate` hook runs with the updated memory. The result gains `updated: true` for these.
  - **Record service** (`createRecordService` result) gains:
    - `lineageOf(rootCid) -> Promise<{ lineage, items, unavailable } | null>` (the existing `readLineage`);
    - `pointImported(memoryId, { root, head }) -> Promise<void>`: sets the pointers to that version (`author` the root's author, hashes of that version's snapshot, `withdrawnAt` from the lineage); throws `HttpError(409, ...)` when the root or that version is not readable;
    - `keepImported(memoryId) -> Promise<{ id, keptAt }>`: 404 without the memory, 409 unless `memory.record.imported` and `memory.record.withdrawnAt`; calls `graph.setKept(id, at)`.
    - `graph` gains `memoriesByRoot(root) -> Promise<Array<{ id, head, text }>>` and `setKept(id, at)` (sets `recordKeptAt`). `markWithdrawn` is unchanged and never clears `recordKeptAt`.
  - **Memory API.** `memory.record` gains `imported: props.source === 'record'` and `kept: Boolean(props.recordKeptAt)`; `edited` is `false` for an imported memory.
  - `server/services/memory-record-state.js` (new, pure, no requires of services): `isWithdrawnImport(m) -> boolean`, true when the memory's source is `record`, it has a withdrawn mark and no kept mark; it accepts both a mapped memory (`m.record`) and raw node properties (`recordWithdrawnAt`, `recordKeptAt`, `source`).
  - **Recall.** `retrieveRelevantMemories` and the MCP memory tools' search and related results leave out memories for which `isWithdrawnImport` is true (the query-service formatter must carry the fields the check needs). MCP `get` by id still returns one, with `withdrawn: true`.
  - **Importer** gains deps `{ records, inbox, graph: { memoriesByRoot, markWithdrawn }, notify, features }` and
    `importByCid(cid) -> Promise<{ cid, kind, root, outcome, inboxId?, memoryId?, message }>` with `outcome` one of `'held'`, `'edit-held'`, `'withdrawn'`, `'stored'`:
    - 409 with the reason when the `ipfs` or `federation` feature is off (no wallet is needed to import).
    - `fetchWithDependencies`, then `records.lineageOf(root)`. If the imported record's CID is in `lineage.rejected`: `HttpError(400, 'This record is not accepted in its history: <reason>')` (the record stays stored).
    - Root held with origin `own` and kind not `annotate`: `HttpError(409, 'This is a record you published')`.
    - `annotate`: `stored`.
    - `publish`, or `patch` when no memory was imported from the root: lineage withdrawn → `HttpError(409, 'This record was withdrawn by its author')`; a memory already imported from the root → `HttpError(409, 'This record is already imported')` with its id in the message; otherwise propose the lineage's current version: `{ kind: 'record', reason: 'Published record by <first 8 of author>…', source: { cid: head, root, author }, proposed: { text, context, category, tags, importance, stage, timestamp, scope: 'shared' } }`. Not held → `HttpError(409, 'Not held for review: <reason>')`. Outcome `held`.
    - `patch` with an imported memory: memory head already equals the lineage head → `stored`; otherwise propose with `source.memoryId` and `previous: { text: <memory text> }`, reason `'Correction by <author>…'`. Outcome `edit-held`.
    - `invalidate`: with an imported memory, `graph.markWithdrawn(root, withdrawn.createdAt)` and `notify({ title: 'A record you imported was withdrawn', body: <the author's note or 'No reason given'>, priority: 'normal', source: 'core:records', dedupKey: 'record-withdrawn:<root>', link: '/memories' })`, outcome `withdrawn`; without one, `stored`.
  - The `record` approval hook (registered in `record-import.js`, like the marketplace hook): `records.pointImported(memory.id, { root: item.source.root, head: item.source.cid })`.
  - `getRecordImporter()` wires the real services lazily.

- [ ] **Step 1: Write the failing tests.**
  - `memory-inbox.test.js`: a `record` proposal is held and approved through `createMemory` with `source: 'record'`; `isUntrustedSource('record')` is true; an item with `source.memoryId` calls `updateMemory` with the proposed text and not `createMemory`, and returns `updated: true`; when `memoryExists` is false it answers 409 and the item is still listed; a scope edit on it is 400.
  - `record-import.test.js` (fake inbox, graph and notify recording calls; real store and record service with fakes as in `record-service.test.js`): publish → `held`, one proposal with `source.cid/root/author` and scope `shared`; the same import again → 409 `Not held for review: duplicate-pending` and still one proposal; publish of a withdrawn lineage → 409; patch with no memory → proposes the head's text; patch with a memory at the old head → `edit-held` with `source.memoryId` and `previous.text`; patch already current → `stored`, no proposal; invalidate with a memory → `markWithdrawn(root, at)` once and one notification whose `dedupKey` names the root; invalidate without a memory → `stored`, no notification; a patch and an invalidate signed by a second key pair → 400 `not accepted in its history`, no proposal, no mark; an annotate by a second key pair → `stored`; own root → 409; federation feature off → 409 before any fetch.
  - `record-service.test.js`: `pointImported` sets root, head, the root's author, both hashes and `withdrawnAt`; `keepImported` is 409 for an own or a not-withdrawn memory and calls `setKept` otherwise.
  - `memory-record-pointers.test.js`: `imported`, `kept`, and `edited === false` for an imported memory whose text differs.
  - `memory-query-service.test.js` and `mcp-memory-tools.test.js`: a withdrawn imported memory is absent from results; the same memory with a kept mark is present; an own withdrawn memory is present.
- [ ] **Step 2: Run** the six files. Expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:unit`. Expected: all pass (a new import cycle, if the guard reports one, is resolved with a lazy require, not a new KNOWN entry, unless the cycle is lazy on both sides as the existing entry is).
- [ ] **Step 5: Commit** `feat(records): hold imported records for review, mark withdrawals, keep withdrawn imports out of recall`.

---

### Task 4: Routes

**Files:**
- Modify: `server/routes/federation/records.js`, `server/services/federation/memory-ipfs-service.js`, `docs/FEDERATION.md` (the generated access table only)
- Test: `tests/unit/record-routes.test.js`

**Interfaces:**
- Consumes: `getRecordImporter().importByCid`, `getRecordService().keepImported`.
- Produces (owner/admin only, each listed in the route header comment):
  - `POST /api/federation/records/import/:cid` → 201 for `held` and `edit-held`, 200 otherwise; body `{ success: true, cid, kind, root, outcome, inboxId?, memoryId?, message }`; audit `federation.record.import` with target the CID and `{ kind, root, outcome }`.
  - `POST /api/federation/records/keep/:memoryId` → 200 `{ success: true, id, keptAt }`; audit `federation.record.keep`.
  - The old `POST /api/federation/ipfs/import/:cid` inbox reason becomes `Imported from IPFS (unsigned)…`, keeping the "shared by" suffix.

- [ ] **Step 1: Write the failing tests** in the style of the existing route tests: both routes refuse a non-owner; statuses 201/200 by outcome; a service `HttpError` passes through with its status; the audit detail holds no text; the old import's reason contains `unsigned`.
- [ ] **Step 2: Run** `node --test tests/unit/record-routes.test.js`. Expected: fail.
- [ ] **Step 3: Implement**, then regenerate the access table the way `scripts/AGENTS.md` describes.
- [ ] **Step 4: Run** `npm run test:unit && npm run lint:server`. Expected: pass.
- [ ] **Step 5: Commit** `feat(records): import and keep routes`.

---

### Task 5: Client

**Files:**
- Modify: `client/src/components/memories/recordState.js`, `RecordBadge.jsx`, `RecordHistory.jsx`, `MemoryInboxPanel.jsx`, `memoryView.js`
- Test: `tests/unit/client-record-state.test.js`

**Interfaces:**
- Consumes: `memory.record.imported`, `memory.record.kept`, the two routes of Task 4, inbox items with `kind: 'record'`, `source.memoryId` and `previous.text`.
- Produces:
  - `recordState` returns, checked before the existing states: `{ kind: 'imported-withdrawn', cid, at, kept }` for an imported memory with `withdrawnAt`; `{ kind: 'imported', cid, author }` for any other imported memory. Own states are unchanged.
  - `RecordBadge`: imported → "From a record by `<first 8 of author>…`" and History; imported-withdrawn → "Withdrawn by its author" with History and **Keep anyway** (confirm dialog: title "Keep this memory?", body saying the author withdrew the record and that keeping it puts the memory back into recall on this server only); kept → "Withdrawn by its author · kept" with History only. No Publish patch and no drift badge on any imported state.
  - `RecordHistory`: unchanged for a record that is not own, except that nothing in it offers Withdraw (already the case when `own` is false); verify Add a note still works for an imported record.
  - `MemoryInboxPanel`: an **Import a record** form (one CID field, an Import button, disabled while empty or in flight) that calls the import route and shows the answer's `message` as a toast (error toast for a refusal); the kind label for `record` is "Published record"; an item with `source.memoryId` is titled "Correction to an imported memory", shows a line diff of `previous.text` against the proposed text with the existing `lineDiff`, and hides the scope control.

- [ ] **Step 1: Write the failing tests** for the new `recordState` cases (imported, imported with `edited: true` still imported and without `canPatch`, imported-withdrawn, kept) and for the label helper.
- [ ] **Step 2: Run** `node --test tests/unit/client-record-state.test.js`. Expected: fail.
- [ ] **Step 3: Implement** within `docs/UX.md` and `docs/THEME.md`.
- [ ] **Step 4: Run** the test file, `npm run lint --prefix client`, `npm run build --prefix client`. Expected: pass.
- [ ] **Step 5: Commit** `feat(client): import a record by CID, corrections in the inbox, imported record badges`.

---

### Task 6: Docs, roadmap, changelog

**Files:**
- Modify: `docs/MEMORIES.md`, `docs/FEDERATION.md`, `docs/DATA.md`, `docs/superpowers/specs/2026-12-11-published-memory-records-design.md`, `PLAN.md`
- Create: `.changelog/published-records-import.md`

- [ ] **Step 1: Write** from the code as built, not from this plan: how to import a record, what each kind does on import, the `record` inbox kind and corrections, withdrawn imports and Keep anyway, the 64 KiB and 50-record limits, the `cid-import` origin. In the spec: delivery item 3 is delivered as 3a and 3b; the withdrawal rule's exact test for "after"; Keep anyway records a kept mark instead of clearing the withdrawn mark; an imported memory is recognised by its `record` source.
- [ ] **Step 2: Update `PLAN.md`:** remove the three follow-ups Task 1 closes and "Import by CID through the memory inbox" from the receiving item; add: an owner importing their own record on a second machine gets an imported memory they cannot patch; an imported record held first as `cid-import` is not protected from unpinning if the same wallet later counts it as its own; records fetched for a refused import stay pinned on the IPFS node's cache but not in the store.
- [ ] **Step 3: Run** `npm run changelog:check`, `node scripts/leak-check.js`, `node scripts/scan-diff.js origin/main...HEAD`. Expected: clean.
- [ ] **Step 4: Commit** `docs(records): importing a record by CID`.
