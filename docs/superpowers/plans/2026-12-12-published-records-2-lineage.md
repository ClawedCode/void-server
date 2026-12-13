# Published Records, Part 2: Patch, Annotate, Withdraw Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner can correct a published memory with a patch, add a note to a record, and withdraw a record, each as a new signed record that links to the old one; the app shows a record's history and when a memory has been edited since it was published.

**Architecture:** A pure lineage module resolves the records of one root into its current version, history, notes and withdrawal. The record service gains `patchMemory`, `withdraw`, `annotate` and `history`, all built on one shared "sign, add to IPFS, store" step. The memory node gains two pointers (`recordContentHash`, `recordWithdrawnAt`); the memory API reports `edited`. The client adds badge states and a History drawer.

**Tech Stack:** Node (CommonJS, `node:test`), Express, `tweetnacl`, `bs58`, Kubo HTTP API, Neo4j, React.

**Spec:** `docs/superpowers/specs/2026-12-11-published-memory-records-design.md` (sections "The record", "Local behaviour", "What the owner sees"). This plan covers its delivery item 2. Importing, mirroring, the Records tab and "Restore to graph" are item 3 and are not built here.

## Global Constraints

- Follow `AGENTS.md`, `server/AGENTS.md`, `client/AGENTS.md` and `.claude/skills/ship/SKILL.md`: no shell strings, no `window.alert`, no hardcoded colours, data only under `data/`, no try/catch where avoidable, one fragment in `.changelog/` for the whole change.
- No new runtime dependency.
- Unit tests live in `tests/unit/`, use `node:test`, and run with no IPFS daemon, no Neo4j and no wallet on disk.
- **Format v1 is frozen.** The two pinned fixtures in `tests/unit/record-format.test.js` must pass with their literals untouched. No change may alter the bytes, CID or signing message of any record that verifies today, or make `verifyRecord` reject a record it accepts today, except the two input rules named in Task 1.
- A `patch` or `invalidate` counts only when its `author` equals the author of its `root`. Anyone's `annotate` counts.
- A `patch` targets the root or an earlier patch of the same root. An `invalidate` targets the root and is final for that lineage.
- A note is at most 2,000 UTF-16 code units and must be well-formed Unicode; required on `annotate`, optional on `patch` and `invalidate`.
- No code path deletes, rewrites or unpins a record whose origin is `own`.
- Audit entries and log lines carry ids, kinds and lengths only: never memory text or a note's text.
- Never start or call the running server, never call a publish, patch, withdraw or unpin endpoint on a live service, never send a request to the local IPFS node, never use a browser tool. Never check out another commit or branch in the worktree. Do not push.
- One implementer works in the worktree at a time. Stage files by path.
- Branch: `feat/published-records-lineage`.

## Review Focus

1. **Two patches of the same record** (published from two machines): exactly one becomes the current version, by the rule in Task 2, and the other stays in the history marked superseded. Tested in Task 2.
2. **Patch or withdraw after the signing wallet changed:** refused with 409 saying the record was published by another wallet; nothing is written. Tested in Task 3.
3. **Patch after a withdrawal, and withdraw twice:** the patch is refused with 409; the second withdraw returns the existing withdrawal and writes nothing. Tested in Task 3.
4. **A record object missing from disk** (deleted by hand): the history still loads and lists what remains, with the missing record named as unavailable; it does not answer 500. Tested in Task 3.
5. **A memory moved out of the shared scope after publishing:** patch is refused with 400, withdraw still works, and the row says its record remains public. Tested in Tasks 3 and 5.

---

### Task 1: Format and store carry-overs

**Files:**
- Modify: `server/services/federation/records/record-format.js`
- Modify: `server/services/federation/records/record-store.js`
- Test: `tests/unit/record-format.test.js`, `tests/unit/record-store.test.js`

**Interfaces:**
- Produces:
  - `contentHash(snapshot) -> string`: SHA-256 hex of `canonicalBytes` of the snapshot **without its `timestamp` field**. Exported from `record-format.js`.
  - `cidDigest(token)` returns `null` for a token longer than 128 characters, before any decoding.
  - `snapshotOf` leaves a timestamp unchanged (so `snapshotProblem` refuses it, naming `timestamp`) when it names a calendar date that does not exist.
  - `store.findOwnRootBySnapshot(hash)`: same result as today, without reading every own publish object on each call.

- [ ] **Step 1: Write the failing tests.**

```js
// record-format.test.js
test('contentHash ignores the timestamp and nothing else', () => {
  const s = sample().memory
  assert.equal(contentHash(s), contentHash({ ...s, timestamp: '2020-01-01T00:00:00.000Z' }))
  assert.notEqual(contentHash(s), contentHash({ ...s, text: s.text + '!' }))
  assert.notEqual(contentHash(s), snapshotHash(s))
})
test('cidDigest refuses a token over 128 characters without decoding it', () => {
  assert.equal(cidDigest('z' + '1'.repeat(200000)), null) // must return at once
})
test('a timestamp naming a date that does not exist is not normalised', () => {
  const m = { content: { text: 'T' }, category: 'emergence', tags: [], importance: 0.5, stage: 1 }
  assert.equal(snapshotOf({ ...m, timestamp: '2026-02-30T00:00:00Z' }).timestamp, '2026-02-30T00:00:00Z')
  assert.match(snapshotProblem(snapshotOf({ ...m, timestamp: '2026-02-30T00:00:00Z' })), /timestamp/)
  assert.equal(snapshotOf({ ...m, timestamp: '2024-02-29T00:00:00Z' }).timestamp, '2024-02-29T00:00:00.000Z')
  assert.equal(snapshotOf({ ...m, timestamp: '2026-12-10T23:30:00-02:00' }).timestamp, '2026-12-11T01:30:00.000Z')
})
// record-store.test.js
test('findOwnRootBySnapshot reads each own publish object at most once', async (t) => {
  // add two own publish records; count fs.promises.readFile calls on objects/ with t.mock.method;
  // call findOwnRootBySnapshot three times for each hash: each object is read once in total,
  // and a record added afterwards is found without re-reading the earlier ones
})
test('a failed log append does not glue the next line onto a fragment', async (t) => {
  // make fs.promises.appendFile write half a line and then reject once (t.mock.method), add() rejects;
  // the next add() succeeds; reload: both the earlier records and the new one are indexed
})
test('a load that fails can be retried', async (t) => {
  // make fs.promises.mkdir reject once; the first call rejects; the second succeeds
})
```

- [ ] **Step 2: Run** `node --test tests/unit/record-format.test.js tests/unit/record-store.test.js`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - Date rule: a matching timestamp string is normalised only when the year, month and day written in it are a real calendar date (check the written `YYYY-MM-DD` with `Date.UTC` and compare the parts back). Time-zone offsets are unaffected.
  - Store: keep a map from snapshot hash to CID for own `publish` records, filled on first use and updated by `add`; an object that cannot be read or verified is left out and tried again on the next call. Set the "log needs a newline" flag before the append and clear it after it succeeds. Clear the cached load promise when loading fails.

- [ ] **Step 4: Run** the two test files. Expected: PASS, pinned fixtures untouched.

- [ ] **Step 5: Commit** `feat(records): content hash, bounded CID decoding and store hardening`.

---

### Task 2: Lineage resolution

**Files:**
- Create: `server/services/federation/records/record-lineage.js`
- Test: `tests/unit/record-lineage.test.js`

**Interfaces:**
- Consumes: record objects as `verifyRecord` returns them, each paired with its CID.
- Produces: `resolveLineage(rootCid, items, lookup) -> lineage`, pure and synchronous.
  - `items`: `Array<{ cid, record }>`: every held record whose `root` is `rootCid`, plus the root itself, in any order.
  - `lookup(cid) -> record | null`: any held record by CID (used only to walk an author's `prev` chain).
  - `lineage`: `{ root, author, versions, head, withdrawn, annotations, rejected }` where
    - `root`: `rootCid`; `author`: the root record's author;
    - `versions`: `Array<{ cid, record, status }>`, the root first, then every accepted patch, ordered by `createdAt` then CID; `status` is `'current'` for exactly one (the head) and `'superseded'` for the rest;
    - `head`: the CID of the current version;
    - `withdrawn`: `null`, or `{ cid, note, createdAt }` of the accepted `invalidate` with the earliest `createdAt` (then smallest CID);
    - `annotations`: `Array<{ cid, record }>` ordered by `createdAt` then CID;
    - `rejected`: `Array<{ cid, reason }>`.
  - Throws `Error('Root record not found')` when `items` has no publish record with CID `rootCid`.

Rules, which the tests fix:
- A `patch` is accepted when its author is the root's author and its `target` is the root or an accepted patch. Otherwise it is rejected with reason `'not by the author of the root'` or `'targets a record outside this lineage'`. Accept in rounds until no more can be accepted, so order of `items` never matters.
- An `invalidate` is accepted when its author is the root's author and its `target` is the root; otherwise rejected with `'not by the author of the root'` or `'must target the root'`.
- An `annotate` is accepted when its `target` is the root, an accepted patch, or an accepted invalidate; otherwise `'targets a record outside this lineage'`. Any author.
- An item whose `root` is not `rootCid`, or a second `publish`, is rejected with `'not part of this lineage'`.
- The head: start at the root; among the accepted patches that target the current node pick the winner and move to it; stop when none target it. The winner between two patches A and B of the same target: A wins if B is reachable from A by following `prev` through `lookup` (A was signed later in the author's chain), and the reverse; if neither is reachable within 10,000 steps, the later `createdAt` wins; if equal, the larger CID as text wins.
- A withdrawal does not change `versions` or `head`.

- [ ] **Step 1: Write the failing tests.** Build real records with `buildRecord` and a fixed keypair (copy the helpers from `tests/unit/record-format.test.js`); a second keypair stands for another author. Cases, each asserting the whole `lineage` shape with `deepEqual` on CIDs and statuses:
  - a root alone: one version, `current`, head is the root, nothing else;
  - root → p1 → p2: head p2, statuses `superseded, superseded, current`, the same result for every permutation of `items`;
  - two patches of the root, p2's `prev` chain reaching p1: p2 wins although its `createdAt` is earlier; then the same pair with no `prev` link between them: later `createdAt` wins; then equal `createdAt`: larger CID wins;
  - a patch of the losing sibling stays accepted and `superseded`, and the head does not move to it;
  - a patch by another author: rejected `'not by the author of the root'`;
  - a patch whose target is a record of another root: rejected `'targets a record outside this lineage'`;
  - an invalidate by the author targeting the root: `withdrawn` set with its note; head and versions unchanged; a second, later invalidate does not replace the first;
  - an invalidate targeting a patch: rejected `'must target the root'`; one by another author: rejected;
  - annotations by the author and by another author on the root and on a patch: both listed, in time order; an annotation on a rejected patch: rejected;
  - no root in `items`: throws.

- [ ] **Step 2: Run** `node --test tests/unit/record-lineage.test.js`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `record-lineage.js`** as plain functions over arrays and maps. No I/O, no dependency on the store or the service.

- [ ] **Step 4: Run** the test file. Expected: PASS.

- [ ] **Step 5: Commit** `feat(records): resolve a record lineage`.

---

### Task 3: Patch, withdraw, annotate and history in the service

**Files:**
- Modify: `server/services/federation/records/record-service.js`
- Modify: `server/services/memory-service.js` (`formatMemoryFromNeo4j`)
- Test: `tests/unit/record-service.test.js`

**Interfaces:**
- Consumes: `contentHash` (Task 1), `resolveLineage` (Task 2), the store.
- Changes to injected dependencies:
  - `graph.setRecordPointers(id, { root, head, author, hash, contentHash })` (one more field);
  - `graph.markWithdrawn(root, at) -> Promise<void>`: sets `recordWithdrawnAt = at` on every memory whose `recordRoot` is `root`.
- Produces on the service:
  - `patchMemory(memoryId, { note = null } = {}) -> Promise<{ cid, record }>`
  - `withdraw(rootCid, { note = null } = {}) -> Promise<{ cid, record, reused: boolean }>`
  - `annotate(targetCid, { note }) -> Promise<{ cid, record }>`
  - `history(rootCid) -> Promise<{ root, author, own, head, withdrawn, versions, annotations, rejected, unavailable }>` where `versions` and `annotations` entries are `{ cid, kind, author, createdAt, note, memory, status? }`, `own` is whether the root's author is the current signing wallet, and `unavailable` is an array of CIDs the log lists for this root whose object could not be read or verified.
  - `publishMemory` unchanged in behaviour, and now also writes `contentHash`.
- Memory API: `memory.record` becomes `{ root, head, author, hash, withdrawnAt, edited } | null`, where `edited` is `true` when the node has `recordContentHash` and it differs from `contentHash(snapshotOf(memory))`, else `false`.

Behaviour, in this order for each call; every refusal happens before anything is written:
- **`patchMemory`**: availability (409) → memory exists (404) → has `record.root` held as own (409 `This memory has no published record`) → root author is the current signing wallet (409 `This record was published by another wallet`) → `isShared` (400 `Only shared memories can be patched; its record remains public`) → snapshot within bounds (400 naming the field) → note valid (400) → lineage resolved; withdrawn (409 `This record was withdrawn`) → `contentHash(snapshot)` equals that of the head's memory (409 `Nothing has changed since publishing`) → build a `patch` with `root`, `target = head`, `prev = headOf(author)`, add to IPFS, store, then `setRecordPointers(id, { root, head: newCid, author, hash, contentHash })`.
- **`withdraw`**: availability → root held as own (404 `Record not found`) → root author is the current wallet (409) → note valid (400) → lineage resolved; already withdrawn: return that record with `reused: true`, after `markWithdrawn` (so a retry converges) → build an `invalidate` targeting the root, add, store, `markWithdrawn(root, createdAt)`; `reused: false`.
- **`annotate`**: availability → target held (404) → note required and valid (400) → build an `annotate` with `root` = the target's root, or the target itself when it is a `publish`, add, store. No pointer change.
- **`history`**: root held (404); read every record the log lists for the root, skipping those that cannot be read or verified into `unavailable`; if the root itself is unavailable answer 409 `The root record is not available on this server`; resolve and shape.
- All four writers go through the same single queue as `publishMemory`.

- [ ] **Step 1: Write the failing tests** in `tests/unit/record-service.test.js`, reusing its fakes (add `markWithdrawn` recording calls, and a `contentHash` in the recorded pointers). Cases:
  - publish then edit the memory's text then `patchMemory`: a `patch` record with `root` and `target` equal to the publish CID, `prev` equal to it, memory equal to the new snapshot; pointers `{ root, head: patchCid, author, hash, contentHash }`; IPFS called twice in total;
  - a second edit and patch targets the first patch;
  - `patchMemory` with nothing changed, and with only the timestamp changed: 409 `Nothing has changed`, nothing written;
  - `patchMemory` on an unpublished memory 409; on a missing memory 404; with a 2,001-character note 400; with a lone surrogate in the note 400;
  - Review Focus 2: publish with wallet A, switch the wallet fake to B, `patchMemory` and `withdraw` both 409 `another wallet`, store unchanged;
  - Review Focus 5: publish, set the memory's scope to a non-shared value, `patchMemory` 400, `withdraw` succeeds;
  - `withdraw`: an `invalidate` targeting the root with the note; `markWithdrawn` called with the root and the record's `createdAt`; Review Focus 3: a second `withdraw` returns the same CID with `reused: true` and one invalidate in the store; `patchMemory` afterwards 409 `withdrawn`;
  - `withdraw` works when the memory has been deleted from the fake graph;
  - `annotate` on the root and on a patch: `root` is the publish CID in both; an empty note 400; an unknown target 404;
  - `history` after publish, patch, annotate, withdraw: `versions` statuses, `head`, `withdrawn.note`, one annotation, `own: true`, `unavailable: []`; with the wallet switched `own: false`;
  - Review Focus 4: delete the patch's object file from the temp store; `history` lists the root as current, names the patch CID in `unavailable`, and does not throw; delete the root's object: 409;
  - `publishMemory` now writes `contentHash` in its pointers, on the fresh path and both reuse paths.

- [ ] **Step 2: Run** the test file. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** Extract from `publish` one internal step `emit(input) -> { cid, record }` (build and sign, add to IPFS with the two 502 cases, store as own) and use it for all four kinds. Real wiring in `getRecordService`: extend the pointer Cypher with `m.recordContentHash = $contentHash`; `markWithdrawn` is `MATCH (m:Memory {recordRoot: $root}) SET m.recordWithdrawnAt = $at`.

- [ ] **Step 4: `formatMemoryFromNeo4j`**: add `edited`. `memory-service.js` must not gain an import cycle (`tests/unit/guards/import-cycles.test.js`): `record-format.js` requires `memory-inbox.js` for its limits; if that makes a cycle, require `record-format` lazily inside the function that computes `edited` and add nothing to the guard's known list without saying so in the report. Add a test (in the memory-service test file that covers `formatMemoryFromNeo4j`, or a new `tests/unit/memory-record-pointers.test.js`): a node with matching `recordContentHash` gives `edited: false`; with changed text `true`; with only a changed timestamp `false`; with no `recordContentHash` `false`; `withdrawnAt` passes through.

- [ ] **Step 5: Run** `node --test tests/unit/record-service.test.js tests/unit/record-lineage.test.js tests/unit/guards/import-cycles.test.js` and the memory-service tests, then `npm run lint:server`. Expected: PASS.

- [ ] **Step 6: Commit** `feat(records): patch, withdraw, annotate and history`.

---

### Task 4: Routes

**Files:**
- Modify: `server/routes/federation/records.js`
- Modify: `docs/FEDERATION.md` (regenerated access table only)
- Test: `tests/unit/record-routes.test.js`

**Interfaces:**
- Produces, all behind `requireFederationRole('admin')`, all JSON:
  - `GET  /api/federation/records/history/:root` → `{ success: true, ...history }`
  - `POST /api/federation/records/patch/:memoryId` body `{ note? }` → 201 `{ success: true, cid, record }`; audit `federation.record.patch`, target `memoryId`, details `{ cid, noteLength }`
  - `POST /api/federation/records/withdraw/:root` body `{ note? }` → 201, or 200 when `reused`; `{ success: true, cid, reused, record }`; audit `federation.record.withdraw`, target `root`, details `{ cid, reused, noteLength }`
  - `POST /api/federation/records/annotate/:cid` body `{ note }` → 201 `{ success: true, cid, record }`; audit `federation.record.annotate`, target the annotated CID, details `{ cid, noteLength }`
  - `noteLength` is the note's length or 0. A `note` that is present and not a string answers 400 `note must be a string` in the route.

- [ ] **Step 1: Write the failing tests**: for each route, the stubbed service result reaches the client with the status above; a service `HttpError` keeps its status; a caller with role `peer` and an anonymous caller get 403 and the service is not called; each audit entry is `deepEqual` to the expected ids-only shape and does not contain the note's text; `note: 5` answers 400 without calling the service.

- [ ] **Step 2: Run** `node --test tests/unit/record-routes.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement**, updating the file's header comment with the four new `METHOD /path  summary` lines. No try/catch.

- [ ] **Step 4: Regenerate** the access table: `node scripts/federation-access-table.js --write`.

- [ ] **Step 5: Run** `node --test tests/unit/record-routes.test.js tests/unit/federation-access-table.test.js tests/unit/federation-route-access.test.js tests/unit/api-catalog.test.js tests/unit/audit-call-sites.test.js tests/unit/async-routes.test.js`. Expected: PASS.

- [ ] **Step 6: Commit** `feat(records): history, patch, withdraw and annotate routes`.

---

### Task 5: Memories page

**Files:**
- Modify: `client/src/components/memories/recordState.js`
- Modify: `client/src/components/memories/RecordBadge.jsx`
- Create: `client/src/components/memories/RecordHistory.jsx`
- Test: `tests/unit/record-state.test.js` (imports the client module with `await import()`; if the unit runner cannot load it, say so in the report and leave the logic covered by the cases listed here in a comment-free pure function)

**Interfaces:**
- Consumes: `memory.record.{ root, head, withdrawnAt, edited }`, the status body `{ available, reason, author }`, the four routes of Task 4.
- Produces:
  - `recordState(memory, status)` returns, in this order of precedence: `{ kind: 'withdrawn', cid, at }` when `record.withdrawnAt`; `{ kind: 'published', cid, edited, shared, canPatch }` when `record` (with `canPatch = edited && shared && available`); then the existing `legacy`, `publish` and `none` states unchanged.
  - `<RecordHistory root open onClose onChanged status />`: a drawer or modal from the UI kit.

- [ ] **Step 1: Write the failing tests** for `recordState`: withdrawn beats edited; published and not edited; edited and shared and available gives `canPatch: true`; edited but not shared gives `canPatch: false` and `shared: false`; edited but publishing unavailable gives `canPatch: false`; the legacy, publish, loading (`status === null`) and none cases from the current file still hold.

- [ ] **Step 2: Run** `node --test tests/unit/record-state.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement the row.** Exact copy:
  - published, not edited: badge `Published`, the short CID and copy button as now, and a `History` button;
  - published and edited: badge `Edited since publishing`, `Publish patch` (shown when `canPatch`), `History`;
  - published, not shared: the line `No longer shared; its record remains public`, `History`;
  - withdrawn: badge `Withdrawn` followed by the date (`withdrawnAt` formatted as the page formats other dates), `History`.
  - `Publish patch` opens the confirm dialog titled `Publish a patch?` with body `This publishes the memory as it is now as a new permanent record that replaces the previous version. The previous version stays in the history.` It uses the same single-flight guard as Publish. Success toast: `Patch published`.

- [ ] **Step 4: Implement `RecordHistory`.** It loads `GET /records/history/:root` when opened and shows loading, error with retry, and loaded states as `docs/UX.md` describes.
  - A header: `Withdrawn <date>` with the note when withdrawn; otherwise nothing.
  - Versions oldest first: kind (`Published`, `Patch`), date, author (the short key, or `you` when it equals `status.author`), the CID with a copy button, the note, and a `Current` or `Superseded` tag. A patch shows a diff of its text against the version it targets using the UI kit's `DiffViewer`; the root shows its text.
  - Notes (annotations) in time order with author and date.
  - If `unavailable` is not empty: `Some records in this history are not available on this server.` with the CIDs.
  - Actions, shown only when publishing is available: `Add a note` (a text area, 2,000 characters maximum with a counter, submit disabled when empty) posts to `annotate` on the current version; `Withdraw` is shown only when `own` and not withdrawn: it opens a dialog titled `Withdraw this record?` with body `This publishes a permanent notice that the record is withdrawn. The record and its history stay; nothing is deleted. A withdrawn record cannot be patched.` and an optional reason field (2,000 characters maximum). After any action succeeds, reload the history and call `onChanged`.
  - Record text from other authors is plain text: render it as text, never as HTML or markdown.

- [ ] **Step 5: Run** `node --test tests/unit/record-state.test.js`, `npm run lint --prefix client`, `npm run build --prefix client`, `npm run smoke:client`. Expected: all pass.

- [ ] **Step 6: Commit** `feat(client): record history, patch, note and withdraw on the Memories page`.

---

### Task 6: Docs, changelog, roadmap and full checks

**Files:**
- Create: one fragment in `.changelog/`
- Modify: `docs/MEMORIES.md` ("Publishing a record": patching, the edited badge, notes, withdrawing, the history, what is still not built: importing and mirroring)
- Modify: `docs/superpowers/specs/2026-12-11-published-memory-records-design.md` (Storage section: the `recordContentHash` pointer and that "edited since publishing" ignores the timestamp, with the reason: a graph export and restore keeps whole seconds only)
- Modify: `PLAN.md` (remove the items this change completed under "Published memory records"; leave the rest)
- Modify: `docs/SECURITY.md` only if it lists audit actions or record behaviour that this change extends

- [ ] **Step 1: Write the docs** from the code, not from this plan. Say only what the branch does. State plainly in `docs/MEMORIES.md`: only the wallet that published a record can patch or withdraw it; a withdrawal is final; anyone's note is shown with its author; a memory whose only change is its timestamp is not shown as edited.

- [ ] **Step 2: Run every local check** in `.claude/skills/ship/SKILL.md`: `npm run test:unit`, `npm run lint:server`, `npm run lint --prefix client`, `npm run build --prefix client`, `npm run smoke`, `npm run changelog:check`, `node scripts/leak-check.js`. Paste the last lines of each in the report. Known load flake: "batch queue: the pending count agrees with the entries after every write" (plugins/void-plugin-mud); rerun that file alone if it fails. Do not fix code in this task: report a code failure exactly.

- [ ] **Step 3: Commit** `docs: patching, notes and withdrawing published records`.
