# Published Records, Part 1: Record Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner can publish a shared memory as one immutable, signed, content-addressed record that the app will never unpin or rewrite.

**Architecture:** Three new modules under `server/services/federation/records/`: a pure format module (canonical bytes, CID, sign, verify), an append-only file store under `data/federation/records/`, and a service that ties them to the wallet, the IPFS node and the memory graph through injected dependencies. The memory node in Neo4j only gains pointers to its record. Existing pin code is left alone except that it refuses to touch records.

**Tech Stack:** Node (CommonJS, `node:test`), Express, `tweetnacl` and `bs58` (already dependencies), Kubo HTTP API through `server/services/ipfs-service.js`, Neo4j through `server/services/neo4j-service.js`, React client.

**Spec:** `docs/superpowers/specs/2026-12-11-published-memory-records-design.md`. This plan covers its delivery item 1 only. Patch, annotate and withdraw (item 2), receiving and mirroring (item 3) and the docs pass (item 4) get their own plans after this one merges.

## Global Constraints

- Follow `AGENTS.md`, `server/AGENTS.md`, `client/AGENTS.md` and `.claude/skills/ship/SKILL.md`: no shell strings, no `window.alert`, no hardcoded colours, user data only under `data/` (paths through `dataPath` from `server/utils/data-dir.js`), no try/catch where avoidable, one fragment in `.changelog/` for the change.
- No new runtime dependency.
- Unit tests live in `tests/unit/`, use `node:test`, and run with no IPFS daemon, no Neo4j and no wallet on disk: every outside dependency of the record service is injected.
- A record is at most 64 KiB (65,536 bytes) of canonical bytes. A note is at most 2,000 characters.
- Memory field bounds equal the memory inbox's and are imported from `server/services/memory-inbox.js`, never copied: text 1 to 4,000 characters, context up to 1,000, at most 20 tags of at most 50 characters, importance 0 to 1, stage 1 to 5 or `null`, category matching the inbox's category pattern.
- A record's signature message is exactly `void-record:v1:` followed by the SHA-256 hex digest of the canonical bytes of the record without `sig`.
- A record's id is a CID version 1, raw codec, SHA-256, base32 lower case.
- Only memories whose scope is `shared` can be published (`isShared` from `server/services/memory-scope.js`).
- No code path deletes, rewrites or unpins a record whose origin is `own`.
- Commits and any push or PR are made as the git user already configured in this checkout. Run `node scripts/leak-check.js` before each commit. Do not push or open a PR unless asked.
- Branch: `feat/published-records-core`, cut from `main`.

## Review Focus

1. **A memory outside the bounds** (empty text, text over 4,000 characters, 21 tags): publishing is refused with a 400 that names the field, and nothing is written. Tested in Task 1 (verify) and Task 3 (publish).
2. **No wallet, or IPFS off or unreachable:** with no wallet or IPFS off, publishing answers 409 with a sentence that says which one; with the IPFS node unreachable it answers 502. Either way nothing is written to the store, the log or the graph. Tested in Task 3.
3. **The IPFS node returns a different CID than the computed one:** the publish fails loudly with a 502, and nothing is logged or pointed at. Tested in Task 3.
4. **Publishing the same memory twice** (double click, or a retry after the graph write failed): one record exists; the second call returns the first record. Tested in Task 3.
5. **A torn log** (the process died mid-append, leaving a half line, or an object file with no log line): the store starts, skips the half line, and still refuses to overwrite the existing object. Tested in Task 2.

---

### Task 1: Record format

**Files:**
- Create: `server/services/federation/records/record-format.js`
- Modify: `server/services/memory-inbox.js` (export its limits)
- Test: `tests/unit/record-format.test.js`

**Interfaces:**
- Consumes: from `memory-inbox.js`, a new export `LIMITS = { MAX_TEXT, MAX_CONTEXT, MAX_TAGS, MAX_TAG, CATEGORY }` built from the constants already in that file.
- Produces:
  - `MAX_RECORD_BYTES = 65536`, `MAX_NOTE = 2000`, `KINDS = ['publish','patch','annotate','invalidate']`
  - `canonicalBytes(value: object) -> Buffer`
  - `cidOf(bytes: Buffer) -> string`
  - `signingMessage(unsigned: object) -> string`
  - `snapshotOf(memory) -> { text, context, category, tags, importance, stage, timestamp }` where `memory` is the shape `memory-service.getMemory` returns (`content.text`, `content.context`, ...)
  - `snapshotHash(snapshot) -> string` (SHA-256 hex of `canonicalBytes(snapshot)`)
  - `snapshotProblem(snapshot) -> string | null`
  - `buildRecord({ kind, author, createdAt, prev, root, target, memory, note }, sign: (message: string) -> string) -> { record, bytes, cid }`
  - `verifyRecord(bytes: Buffer, expectedCid?: string) -> { ok: true, record, cid } | { ok: false, error: string }`

- [ ] **Step 1: Write the failing tests** in `tests/unit/record-format.test.js`. Use a fixed keypair: `nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))`, author `bs58.encode(publicKey)`, and `sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))`. A helper `sample()` returns the build input `{ kind: 'publish', author, createdAt: '2026-12-11T00:00:00.000Z', prev: null, root: null, target: null, memory: { text: 'The loom holds.', context: '', category: 'emergence', tags: ['a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' }, note: null }`.

```js
test('canonical bytes sort keys at every depth and carry no whitespace', () => {
  assert.equal(canonicalBytes({ b: 1, a: { d: null, c: 'x' } }).toString(), '{"a":{"c":"x","d":null},"b":1}')
})
test('canonical bytes refuse undefined, non-finite numbers and non-plain values', () => {
  assert.throws(() => canonicalBytes({ a: undefined }))
  assert.throws(() => canonicalBytes({ a: NaN }))
  assert.throws(() => canonicalBytes({ a: new Date() }))
})
test('cidOf is CIDv1 raw sha2-256 in base32', () => {
  // the well-known CID of the 12 bytes "hello world\n" added with --cid-version=1 --raw-leaves
  assert.equal(cidOf(Buffer.from('hello world\n')), 'bafkreifjjcie6lypi6ny7amxnfftagclbuxndqonfipmb64f2km2devei4')
})
test('a built record verifies and its cid is stable', () => {
  const a = buildRecord(sample(), sign), b = buildRecord(sample(), sign)
  assert.equal(a.cid, b.cid)
  assert.match(a.cid, /^bafkrei[a-z2-7]{52}$/)
  assert.deepEqual(verifyRecord(a.bytes, a.cid), { ok: true, record: a.record, cid: a.cid })
})
test('tags are stored sorted', () => {
  assert.deepEqual(buildRecord({ ...sample(), memory: { ...sample().memory, tags: ['b', 'a'] } }, sign).record.memory.tags, ['a', 'b'])
})
test('verification fails for each kind of damage', () => {
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const bad = (change) => verifyRecord(canonicalBytes({ ...record, ...change }))
  assert.match(verifyRecord(bytes, cidOf(Buffer.from('x'))).error, /CID/)
  assert.match(bad({ memory: { ...record.memory, text: 'changed' } }).error, /signature/i)
  assert.match(bad({ extra: 1 }).error, /field/i)
  assert.match(bad({ kind: 'delete' }).error, /kind/i)
  assert.match(verifyRecord(Buffer.from(JSON.stringify(record, null, 2))).error, /canonical/i)
  assert.match(verifyRecord(Buffer.alloc(MAX_RECORD_BYTES + 1, 0x20)).error, /64 KiB/)
  assert.match(verifyRecord(Buffer.from('not json')).error, /JSON/)
  assert.equal(verifyRecord(bytes, cid).ok, true)
})
test('each kind requires its own fields', () => {
  const build = (over) => () => buildRecord({ ...sample(), ...over }, sign)
  assert.throws(build({ root: 'bafkreix' }), /publish/)                       // publish: prev any, root/target null, memory set
  assert.throws(build({ kind: 'patch' }), /patch/)                            // patch: root, target and memory set
  assert.throws(build({ kind: 'annotate', memory: null }), /annotate/)        // annotate: root, target and note set, memory null
  assert.throws(build({ kind: 'invalidate', memory: null }), /invalidate/)    // invalidate: root and target set, memory null
})
test('snapshot bounds come from the inbox and name the field', () => {
  const s = sample().memory
  assert.equal(snapshotProblem(s), null)
  assert.match(snapshotProblem({ ...s, text: '' }), /text/)
  assert.match(snapshotProblem({ ...s, text: 'x'.repeat(4001) }), /text/)
  assert.match(snapshotProblem({ ...s, context: 'x'.repeat(1001) }), /context/)
  assert.match(snapshotProblem({ ...s, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }), /tags/)
  assert.match(snapshotProblem({ ...s, importance: 2 }), /importance/)
  assert.match(snapshotProblem({ ...s, stage: 9 }), /stage/)
  assert.match(snapshotProblem({ ...s, category: 'Bad Category' }), /category/)
})
test('snapshotOf reads the memory-service shape and snapshotHash ignores tag order', () => {
  const memory = { id: 'm1', content: { text: 'T', context: 'C', impact: 'i' }, category: 'emergence', tags: ['b', 'a'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z', embedding: [1] }
  assert.deepEqual(snapshotOf(memory), { text: 'T', context: 'C', category: 'emergence', tags: ['a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
  assert.equal(snapshotHash(snapshotOf(memory)), snapshotHash(snapshotOf({ ...memory, tags: ['a', 'b'] })))
})
```

- [ ] **Step 2: Run** `node --test tests/unit/record-format.test.js`. Expected: FAIL, cannot find module `record-format`.

- [ ] **Step 3: Export `LIMITS` from `server/services/memory-inbox.js`**, built from its existing `MAX_TEXT`, `MAX_CONTEXT`, `MAX_TAGS`, `MAX_TAG` and `CATEGORY` constants.

- [ ] **Step 4: Implement `record-format.js`.** Decisions the tests do not fix:
  - `cidOf`: the multihash is the bytes `0x12 0x20` plus the SHA-256 digest; the CID is `0x01 0x55` plus the multihash, encoded as RFC 4648 base32, lower case, no padding, prefixed with `b`.
  - The record object always has exactly the eleven fields of the spec's table, with `type: 'void-record'` and `v: 1`; unused ones are `null`.
  - `verifyRecord` checks in the spec's order (size, parse and shape, canonical round trip, signature, CID) and returns the first failure. bs58 and nacl throw on malformed input: wrap that one call, as `signedBy` does in `memory-signing-service.js`.
  - `author` must decode to 32 bytes; `createdAt` must be an ISO 8601 UTC string that survives `new Date(x).toISOString() === x`; `prev`, `root` and `target` are `null` or match `/^bafkrei[a-z2-7]{52}$/`; `note` is `null` or a string of 1 to 2,000 characters.
  - `verifyRecord` applies `snapshotProblem` to `memory` when it is present.

- [ ] **Step 5: Run** `node --test tests/unit/record-format.test.js tests/unit/memory-inbox.test.js`. Expected: PASS.

- [ ] **Step 6: Commit** `feat(federation): record format with canonical bytes, CID and signature`.

---

### Task 2: Record store

**Files:**
- Create: `server/services/federation/records/record-store.js`
- Test: `tests/unit/record-store.test.js`

**Interfaces:**
- Consumes: `verifyRecord`, `snapshotHash` from Task 1; `writeFileAtomic` from `server/lib/atomic-json.js`; `dataPath` from `server/utils/data-dir.js`.
- Produces: `createRecordStore({ dir = dataPath('federation', 'records'), now = () => new Date() } = {})` returning
  - `load() -> Promise<void>` (idempotent; every other method awaits it)
  - `add({ cid, bytes, record, origin }) -> Promise<{ added: boolean }>` where `origin` is `'own'`, a server id, or `'cid-import'`
  - `get(cid) -> Promise<{ record, bytes, origin } | null>`
  - `has(cid) -> Promise<boolean>`
  - `isOwn(cid) -> Promise<boolean>`
  - `list({ origin, author, root } = {}) -> Promise<Array<{ cid, kind, author, root, target, origin, at }>>`, oldest first
  - `headOf(author) -> Promise<string | null>`: the CID of that author's most recently added record
  - `findOwnRootBySnapshot(hash) -> Promise<string | null>`: the CID of an own `publish` record whose `snapshotHash(record.memory)` equals `hash`
  - and `getRecordStore()` returning a shared default instance.

- [ ] **Step 1: Write the failing tests.** Each test uses a fresh directory from `fs.mkdtemp`. Build records with the Task 1 helpers.

```js
test('add writes the object once, appends one log line, and is found again after a reload', async () => {
  const store = createRecordStore({ dir })
  assert.deepEqual(await store.add({ cid, bytes, record, origin: 'own' }), { added: true })
  assert.deepEqual(await store.add({ cid, bytes, record, origin: 'own' }), { added: false })
  assert.equal(fs.readFileSync(path.join(dir, 'objects', `${cid}.json`)).equals(bytes), true)
  const lines = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(lines.length, 1)
  assert.deepEqual(Object.keys(lines[0]).sort(), ['at', 'author', 'cid', 'event', 'kind', 'origin', 'root', 'target'])
  assert.equal(lines[0].event, 'created')
  const again = createRecordStore({ dir })
  assert.equal(await again.isOwn(cid), true)
  assert.equal((await again.get(cid)).bytes.equals(bytes), true)
})
test('a record from elsewhere is logged as received and is not own', async () => { /* origin 'peer-1' -> event 'received', isOwn false */ })
test('headOf follows the order records were added; findOwnRootBySnapshot matches own publish records only', async () => { /* two own records by one author; one 'peer-1' record with the same snapshot is not returned */ })
test('a half-written last log line is skipped', async () => {
  // add one record, then append '{"at":"2026' with no newline, then reload
  assert.equal((await createRecordStore({ dir }).list()).length, 1)
})
test('an object file with no log line is never overwritten', async () => {
  // write objects/<cid>.json by hand with other bytes, then add({ cid, bytes, ... })
  await assert.rejects(store.add({ cid, bytes, record, origin: 'own' }), /already exists/)
})
test('add refuses bytes that do not verify to the given cid', async () => {
  await assert.rejects(store.add({ cid, bytes: Buffer.from('{}'), record, origin: 'own' }))
})
```

- [ ] **Step 2: Run** `node --test tests/unit/record-store.test.js`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `record-store.js`.** Decisions:
  - Layout: `<dir>/objects/<cid>.json` and `<dir>/log.jsonl`, directories created with mode `0o700` on first use.
  - `add` verifies with `verifyRecord(bytes, cid)`, then writes the object with `writeFileAtomic` only if the file does not exist; if it exists with identical bytes and an index entry, it returns `{ added: false }`; if it exists with identical bytes and no index entry (a crash before the log append), it appends the log line and returns `{ added: true }`; if the bytes differ it rejects with `Record object <cid> already exists with different content`.
  - The log line is `{ at, event, cid, kind, author, root, target, origin }` with `event` `created` for `own` and `received` otherwise, appended with `fs.promises.appendFile`. Calls to `add` are serialised through one promise chain per store.
  - `load` reads the log line by line, ignores lines that do not parse, and builds maps by CID, by root and by author. There is no method that removes an entry; the `dropped` event belongs to a later plan.

- [ ] **Step 4: Run** the test file. Expected: PASS.

- [ ] **Step 5: Commit** `feat(federation): append-only record store`.

---

### Task 3: Record service and publish

**Files:**
- Create: `server/services/federation/records/record-service.js`
- Modify: `server/services/ipfs-service.js` (`pinBuffer` accepts add options)
- Modify: `server/services/memory-service.js` (`formatMemoryFromNeo4j` returns record pointers)
- Test: `tests/unit/record-service.test.js`

**Interfaces:**
- Consumes: Task 1 and Task 2 exports; `HttpError` from `server/lib/http-error.js`; `isShared` from `server/services/memory-scope.js`.
- Produces:
  - `createRecordService({ store, wallet, ipfs, graph, features, now })` where
    - `wallet = { author() -> string | null, sign(author, message) -> string }`
    - `ipfs = { addRecord(bytes, cid) -> Promise<string> }` (returns the CID the node reports)
    - `graph = { getMemory(id) -> Promise<memory | null>, setRecordPointers(id, { root, head, author, hash }) -> Promise<void> }`
    - `features = { isEnabled(id) -> boolean }`
  - methods: `availability() -> { available: boolean, reason: string | null, author: string | null }`, `publishMemory(memoryId) -> Promise<{ cid, record, reused: boolean }>`, `listOwn() -> Promise<Array>`, `isOwnRecord(cid) -> Promise<boolean>`
  - `getRecordService()`: the default instance wired to the real wallet service (`defaultSigningWallet` from `memory-signing-service.js` and `walletService.signMessage`), `ipfsService.pinBuffer`, `memory-service` and Neo4j, the feature registry and `getRecordStore()`.
  - `ipfsService.pinBuffer(content, metadata, { cidV1Raw = false } = {})`: with `cidV1Raw` the add request is `add?pin=true&cid-version=1&raw-leaves=true`.
  - `memory-service` memories gain `record: { root, head, author, hash, withdrawnAt } | null` (from node properties `recordRoot`, `recordHead`, `recordAuthor`, `recordHash`, `recordWithdrawnAt`) and `legacyPin: string | null` (the node's `ipfsCid` when it has no `recordRoot`).

- [ ] **Step 1: Write the failing tests.** Fakes: a real `createRecordStore` on a temp dir; `wallet` from the Task 1 keypair; `ipfs.addRecord = async (bytes, cid) => cid` recording its calls; `graph` backed by a `Map` of memories shaped like `memory-service.getMemory` output with `scope: 'shared'`; `features.isEnabled = () => true`; `now = () => new Date('2026-12-11T00:00:00.000Z')`.

```js
test('publishing writes one verified own record and points the memory at it', async () => {
  const { cid, record, reused } = await service.publishMemory('m1')
  assert.equal(reused, false)
  assert.equal(record.kind, 'publish'); assert.equal(record.prev, null); assert.equal(record.author, author)
  assert.equal(record.createdAt, '2026-12-11T00:00:00.000Z')
  assert.deepEqual(record.memory, snapshotOf(memories.get('m1')))
  assert.equal(await store.isOwn(cid), true)
  assert.deepEqual(pointers.get('m1'), { root: cid, head: cid, author, hash: snapshotHash(record.memory) })
})
test('the second record of an author links to the first', async () => {
  const first = await service.publishMemory('m1'); const second = await service.publishMemory('m2')
  assert.equal(second.record.prev, first.cid)
})
test('publishing a memory that already has a record returns it and writes nothing', async () => {
  const first = await service.publishMemory('m1')
  memories.get('m1').record = { root: first.cid, head: first.cid, author }
  const again = await service.publishMemory('m1')
  assert.equal(again.cid, first.cid); assert.equal(again.reused, true)
  assert.equal((await store.list()).length, 1)
})
test('a retry after the graph write failed reuses the stored record', async () => {
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.publishMemory('m1'))
  graph.setRecordPointers = async (id, p) => { pointers.set(id, p) }
  const retry = await service.publishMemory('m1')
  assert.equal(retry.reused, true); assert.equal((await store.list()).length, 1)
  assert.equal(pointers.get('m1').root, retry.cid)
})
test('two publishes of one memory at once produce one record', async () => {
  const [a, b] = await Promise.all([service.publishMemory('m1'), service.publishMemory('m1')])
  assert.equal(a.cid, b.cid); assert.equal((await store.list()).length, 1)
})
test('refusals write nothing', async () => {
  const refused = async (setup, status, pattern) => {
    setup()
    await assert.rejects(service.publishMemory('m1'), (e) => e.status === status && pattern.test(e.message))
    assert.equal((await store.list()).length, 0); assert.equal(pointers.size, 0)
  }
  await refused(() => { memories.delete('m1') }, 404, /not found/i)                       // then restore m1
  await refused(() => { memories.get('m1').scope = 'space:x' }, 400, /shared/)
  await refused(() => { memories.get('m1').content.text = 'x'.repeat(4001) }, 400, /text/)
  await refused(() => { wallet.author = () => null }, 409, /wallet/i)
  await refused(() => { features.isEnabled = (id) => id !== 'ipfs' }, 409, /IPFS/)
  await refused(() => { ipfs.addRecord = async () => { throw new Error('ECONNREFUSED') } }, 502, /IPFS/)
  await refused(() => { ipfs.addRecord = async () => 'bafkreiother' }, 502, /different CID/)
})
test('availability names what is missing', () => { /* no wallet -> { available: false, reason: /wallet/i, author: null }; all present -> { available: true, reason: null, author } */ })
```

Each `refused` case resets the fakes it changed before the next one.

- [ ] **Step 2: Run** `node --test tests/unit/record-service.test.js`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `publishMemory`** in this order, so a failure at any step leaves nothing half done and a retry converges:
  1. `availability()`; not available is `HttpError(409, reason)`.
  2. Load the memory (404), check `isShared` (400), take `snapshotOf` and check `snapshotProblem` (400 naming the field).
  3. If the memory already has `record.root` and the store holds it as own, return it with `reused: true`.
  4. If `store.findOwnRootBySnapshot(hash)` finds a record, set the pointers and return it with `reused: true`.
  5. `buildRecord` with `prev = await store.headOf(author)`.
  6. `ipfs.addRecord(bytes, cid)`: a thrown error is `HttpError(502, 'IPFS did not accept the record: …')`; a returned CID that differs is `HttpError(502, 'IPFS returned a different CID …')`.
  7. `store.add({ cid, bytes, record, origin: 'own' })`.
  8. `graph.setRecordPointers(id, { root: cid, head: cid, author, hash })`.

  Calls to `publishMemory` are serialised through one promise chain per service, which is what makes the concurrent test pass.

- [ ] **Step 4: Implement the real wiring** (`getRecordService`), the `pinBuffer` option, and the two new fields in `formatMemoryFromNeo4j`. `setRecordPointers` is one Cypher `MATCH (m:Memory {id: $id}) SET m.recordRoot = $root, m.recordHead = $head, m.recordAuthor = $author, m.recordHash = $hash`. The real `ipfs.addRecord` calls `pinBuffer(bytes, { name: `record-${cid}`, type: 'record', source: 'void-record' }, { cidV1Raw: true })` and returns `pin.cid`. `availability` requires the `wallet`, `ipfs` and `federation` features enabled and a signing wallet; each missing piece has its own sentence.

- [ ] **Step 5: Run** `node --test tests/unit/record-service.test.js tests/unit/ipfs-config-init.test.js tests/unit/plugin-ipfs.test.js` and the memory-service tests (`node scripts/test-unit.js` filters by path; run the whole suite if unsure). Expected: PASS.

- [ ] **Step 6: Commit** `feat(federation): publish a shared memory as a signed record`.

---

### Task 4: Records cannot be unpinned

**Files:**
- Modify: `server/services/federation/memory-ipfs-service.js` (`unpinMemory`, `pinMemory`)
- Modify: `server/routes/ipfs.js` (`DELETE /pin/:cid`, `DELETE /pinata/pin/:cid`)
- Test: `tests/unit/record-unpin-refusal.test.js`

**Interfaces:**
- Consumes: `getRecordService().isOwnRecord(cid)` from Task 3.
- Produces: no new exports. Behaviour: the two unpin routes answer 409 `{ success: false, error: 'This CID is a published record and cannot be unpinned. Published records are permanent.' }` for an own record; `unpinMemory` returns `{ success: false, error }` with the same sentence when the memory's `ipfsCid` is an own record; `pinMemory` returns `{ success: false, error: 'This memory is already published as a record.' }` for a memory with `recordRoot`.

- [ ] **Step 1: Write the failing tests.** Mount `server/routes/ipfs.js` on a bare Express app with `supertest`-free plain `http` requests, as `tests/unit/audio-routes.test.js` does; replace `isOwnRecord` on the shared record service with a stub that returns `true` for one CID, and `ipfsService.checkDaemon`, `unpin` and `unpinFromPinata` with `t.mock.method` stubs that count calls.

```js
test('DELETE /pin/:cid refuses an own record and does not call the node', async (t) => { /* 409, error matches /published record/, unpin called 0 times */ })
test('DELETE /pin/:cid still unpins anything else', async (t) => { /* 200, unpin called once */ })
test('DELETE /pinata/pin/:cid refuses an own record', async (t) => { /* 409, unpinFromPinata called 0 times */ })
test('pinMemory refuses a memory that has a record', async () => {
  assert.deepEqual(await memoryIpfs.pinMemory({ id: 'm1', scope: 'shared', recordRoot: 'bafkreix' }), { success: false, error: 'This memory is already published as a record.' })
})
```

- [ ] **Step 2: Run** the test file. Expected: FAIL (200 instead of 409).

- [ ] **Step 3: Implement** the three refusals and the `pinMemory` check. Keep the existing behaviour for every other CID byte for byte.

- [ ] **Step 4: Run** the test file and `node --test tests/unit/ipfs-status-offline.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(federation): refuse to unpin published records`.

---

### Task 5: Routes

**Files:**
- Create: `server/routes/federation/records.js`
- Modify: `server/routes/federation/index.js` (mount after `./memory-ipfs`)
- Modify: `docs/FEDERATION.md` (regenerated access table only)
- Test: `tests/unit/record-routes.test.js`

**Interfaces:**
- Consumes: `getRecordService()` from Task 3; `requireFederationRole` from `server/middleware/federation-auth.js`; `audit` from `server/services/audit-log.js`.
- Produces, all behind `requireFederationRole('admin')`:
  - `GET /api/federation/records/status` -> `{ success: true, available, reason, author }`
  - `GET /api/federation/records/own` -> `{ success: true, count, records: [{ cid, kind, author, root, target, at }] }`
  - `POST /api/federation/records/publish/:memoryId` -> 201 `{ success: true, cid, reused, record }`; writes audit entry `federation.record.publish` with target `memoryId` and details `{ cid, reused }`.

- [ ] **Step 1: Write the failing tests**: with the record service's methods stubbed, the publish route returns 201 with the stub's result and records one audit entry whose details carry the CID and no memory text; an `HttpError(409, …)` from the service reaches the client as 409 with its message; `GET /records/own` returns the stub's list. Follow `tests/unit/memory-inbox-routes.test.js` for how routes are mounted and errors are rendered.

- [ ] **Step 2: Run** the test file. Expected: FAIL, module not found.

- [ ] **Step 3: Implement the router.** The file opens with the `METHOD /path  summary` header comment that `docs/API.md` describes. Errors propagate to the app's error handler; no try/catch.

- [ ] **Step 4: Regenerate the access table:** `node scripts/federation-access-table.js --write`.

- [ ] **Step 5: Run** `node --test tests/unit/record-routes.test.js tests/unit/federation-access-table.test.js tests/unit/federation-route-access.test.js tests/unit/api-catalog.test.js tests/unit/audit-call-sites.test.js tests/unit/async-routes.test.js`. Expected: PASS. If a guard names a list the new route or audit action must be added to, add it there.

- [ ] **Step 6: Commit** `feat(federation): record status, list and publish routes`.

---

### Task 6: Memories page

**Files:**
- Create: `client/src/components/memories/RecordBadge.jsx`
- Modify: `client/src/components/memories/MemoriesTab.jsx` (render the badge and action in each memory row, beside the existing delete button near line 487)
- Modify: `client/src/pages/MemoriesPage.jsx` only if the record status must be fetched there to reach the tab

**Interfaces:**
- Consumes: `memory.record`, `memory.legacyPin`, `memory.scope` from Task 3; the routes from Task 5; the client's existing API helper, `confirm` from `client/src/components/ui` (ConfirmDialog), `CopyButton`, `toast`.
- Produces: `<RecordBadge memory status onPublished />` where `status` is the body of `GET /api/federation/records/status`.

- [ ] **Step 1: Implement `RecordBadge`.** States, in this order:
  - `memory.record` present: a badge reading `Published`, the first 12 characters of `record.head` followed by `…`, and a `CopyButton` for the full CID.
  - `memory.legacyPin` present: a badge reading `Legacy pin`, and, when publishing is available, a `Publish as record` button.
  - Scope is shared and publishing is available: a `Publish` button.
  - Scope is shared and publishing is not available: the `Publish` button disabled, with `status.reason` as its title.
  - Otherwise render nothing.

  The publish buttons open the confirm dialog with title `Publish this memory?` and body `A published record is permanent. It is signed with your wallet and stored on IPFS, and this app will never delete or change it. Later corrections are published as new records. Other nodes may keep copies.` On confirm, `POST /api/federation/records/publish/:id`; on success toast `Published` and call `onPublished`; on failure toast the server's error message. Buttons meet the 44px touch target in `docs/UX.md`; colours come from theme classes.

- [ ] **Step 2: Wire it into `MemoriesTab.jsx`:** fetch the status once when the tab mounts (a failed fetch means not available, with the reason `Could not check publishing`), pass it to each row, and refresh the list after a publish. The delete confirmation for a memory with `record` gains the sentence `Its published record stays on IPFS.`

- [ ] **Step 3: Run** `npm run lint --prefix client` and `npm run build --prefix client`. Expected: both succeed.

- [ ] **Step 4: Verify in the running app.** Start the stack (`docker compose up -d`, `pm2 restart void-server`), open the Memories page, publish a shared memory, and check: the badge appears with a CID starting `bafkrei`; `data/federation/records/log.jsonl` has one `created` line; `curl -s -X POST "http://127.0.0.1:5001/api/v0/block/stat?arg=<cid>"` returns the block; the IPFS page refuses to unpin that CID with the published-record message; a second click on a fresh page load shows no Publish button. If the stack cannot be started, say so in the hand-back instead of claiming this step.

- [ ] **Step 5: Commit** `feat(client): publish a memory as a record from the Memories page`.

---

### Task 7: Changelog, data doc and full checks

**Files:**
- Create: one fragment in `.changelog/` (format in `.changelog/README.md`)
- Modify: `docs/DATA.md` (add `data/federation/records/`: `objects/<cid>.json` and `log.jsonl`, append-only, included in snapshots)
- Modify: `docs/MEMORIES.md` (a short "Publishing a record" section: what it does, that it is permanent within the app, that the owner's wallet signs it, the field limits, and that a legacy pin can be published as a record)

- [ ] **Step 1: Write the fragment and the two doc changes.** The fragment is an "Added" entry: publishing a shared memory as a permanent signed record on IPFS, and published records being refused by unpin. The honest limit goes in `docs/MEMORIES.md` in these words: `The app never deletes or changes a published record. The owner of a machine can still remove files by hand; a record outlives its publisher only when other nodes hold copies.`

- [ ] **Step 2: Run every local check in `.claude/skills/ship/SKILL.md`**, at least `npm run test:unit`, `npm run lint:server`, `npm run lint --prefix client`, `npm run build --prefix client`, `npm run smoke` and `node scripts/leak-check.js`. Expected: all pass. A timing test that fails once under load and passes on rerun is a known flake; anything else is a real failure to fix.

- [ ] **Step 3: Commit** `docs: published records in the data and memory guides`.
