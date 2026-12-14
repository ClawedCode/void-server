// Entity linking: whole-word matching of names and aliases, validation, and the create/link/unlink paths with a
// stubbed graph (the Cypher itself was checked against Neo4j by hand; see ADR 0021).
const test = require('node:test')
const assert = require('node:assert/strict')
const { findMentions, normalizeKey, validateEntity, keysOf, createMemoryEntities, STATEMENTS } = require('../../server/services/memory-entities')

const ent = (id, ...names) => ({ id, keys: names.map(normalizeKey) })

test('a name or alias links only as a whole word, case and spacing ignored', () => {
  const entities = [ent('ada', 'Ada', 'Ada Lovelace'), ent('loom', 'The Loom'), ent('cafe', 'Café Noir')]
  assert.deepEqual(findMentions('Talked with ADA about it', entities), ['ada'])
  assert.deepEqual(findMentions("Ada's notes", entities), ['ada'], 'a possessive still names her')
  assert.deepEqual(findMentions('Adam and Canada', entities), [], 'no match inside another word')
  assert.deepEqual(findMentions('work on   the\nloom continues', entities), ['loom'], 'whitespace runs count as one space')
  assert.deepEqual(findMentions('met at café noir', entities), ['cafe'], 'letters beyond ASCII')
  assert.deepEqual(findMentions('', entities), [])
  assert.deepEqual(findMentions('a', [ent('a', 'a')]), [], 'keys shorter than two characters never match')
})

test('an entity is validated: name, kind and aliases', () => {
  assert.deepEqual(validateEntity({ name: '  Ada  Lovelace ' }), { name: 'Ada Lovelace', kind: 'thing', aliases: [] })
  assert.deepEqual(validateEntity({ name: 'Ada', kind: 'person', aliases: ['A. L.', 'A. L.'] }).aliases, ['A. L.'])
  assert.throws(() => validateEntity({ name: '' }), /name must be/)
  assert.throws(() => validateEntity({ name: 'x' }), /at least 2/)
  assert.throws(() => validateEntity({ name: 'Ada', kind: 'alien' }), /kind must be one of/)
  assert.throws(() => validateEntity({ name: 'Ada', aliases: 'Ada L' }), /aliases must be a list/)
  assert.throws(() => validateEntity({ name: 'Ada', colour: 'red' }), /unknown entity field colour/)
  assert.deepEqual(validateEntity({ kind: 'place' }, { partial: true }), { kind: 'place' })
  assert.deepEqual(keysOf({ name: 'Ada', aliases: ['ADA', 'Ada L'] }), ['ada', 'ada l'])
})

// A graph stub: answers by statement, records writes
const fakeDb = (answers = {}) => {
  const calls = []
  const answer = (cypher, params) => {
    calls.push({ cypher, params })
    const entry = Object.entries(STATEMENTS).find(([, s]) => s === cypher)
    const fn = entry && answers[entry[0]]
    return typeof fn === 'function' ? fn(params) : fn || []
  }
  return { calls, isAvailable: async () => true, read: async (c, p) => answer(c, p), write: async (c, p) => answer(c, p) }
}

test('creating an entity whose name another one has is a conflict (409), nothing written', async () => {
  const db = fakeDb({ conflict: [{ id: 'ent_aaaaaaaaaaaa', name: 'Ada' }] })
  const entities = createMemoryEntities({ db, log: () => {} })
  await assert.rejects(entities.create({ name: 'ada' }), (err) => err.status === 409 && /Ada/.test(err.message))
  assert.ok(!db.calls.some(c => c.cypher === STATEMENTS.create))
})

test('a new entity links the memories that name it, and only those', async () => {
  const db = fakeDb({
    create: (p) => [{ entity: { id: p.id, name: p.name, kind: p.kind, aliases: p.aliases } }],
    scan: [{ id: 'm1', content: 'Ada wrote this' }, { id: 'm2', content: 'Adams family' }],
    link: (p) => p.entityIds.map(id => ({ id, active: true }))
  })
  const entities = createMemoryEntities({ db, randomId: () => '0123456789ab', log: () => {} })
  const { entity, linked } = await entities.create({ name: 'Ada', kind: 'person' })
  assert.equal(entity.id, 'ent_0123456789ab')
  assert.equal(linked, 1)
  const links = db.calls.filter(c => c.cypher === STATEMENTS.link)
  assert.deepEqual(links.map(c => [c.params.memoryId, c.params.by]), [['m1', 'match']])
  assert.deepEqual(db.calls.find(c => c.cypher === STATEMENTS.create).params.source, 'owner')
})

test('a written memory is linked to the entities it names; a revoked link is not counted', async () => {
  const db = fakeDb({
    keys: [{ id: 'ent_a', keys: ['ada'] }, { id: 'ent_b', keys: ['loom'] }],
    link: () => [{ id: 'ent_a', active: false }, { id: 'ent_b', active: true }]
  })
  const entities = createMemoryEntities({ db })
  assert.equal(await entities.linkMemory('m1', 'Ada at the Loom'), 1)
  assert.deepEqual(db.calls.find(c => c.cypher === STATEMENTS.link).params, { memoryId: 'm1', entityIds: ['ent_a', 'ent_b'], by: 'match' })
  // No entities: no link query at all
  const empty = fakeDb()
  assert.equal(await createMemoryEntities({ db: empty }).linkMemory('m1', 'Ada'), 0)
  assert.ok(!empty.calls.some(c => c.cypher === STATEMENTS.link))
  // Neo4j down: nothing, no throw
  assert.equal(await createMemoryEntities({ db: { ...db, isAvailable: async () => false } }).linkMemory('m1', 'Ada'), 0)
})

test('unlinking marks the link revoked; with no active link it is a 404', async () => {
  const entity = [{ entity: { id: 'ent_0123456789ab', name: 'Ada' } }]
  const db = fakeDb({ get: entity, unlink: [{ revoked: 0 }] })
  const entities = createMemoryEntities({ db })
  await assert.rejects(entities.unlink('ent_0123456789ab', 'm1'), (err) => err.status === 404)
  assert.match(STATEMENTS.unlink, /SET r\.revokedAt = datetime\(\)/)
  assert.doesNotMatch(STATEMENTS.unlink, /DELETE/, 'an unlink never deletes the relationship')
  await assert.rejects(entities.get('nope'), (err) => err.status === 400)
})

test('matching never re-makes a revoked link; a link by hand clears the mark', () => {
  assert.match(STATEMENTS.link, /MERGE \(m\)-\[r:MENTIONS\]->\(e\)\s+ON CREATE SET r\.by = \$by/)
  assert.doesNotMatch(STATEMENTS.link, /revokedAt = null/)
  assert.match(STATEMENTS.ownerLink, /r\.revokedAt = null/)
})
