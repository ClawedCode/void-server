/**
 * Memory entities: the people, projects, places and ideas memories talk about (ADR 0021)
 *
 * An entity is an (:Entity) node with a name, a kind and aliases. A memory that mentions it has a
 * (:Memory)-[:MENTIONS]->(:Entity) relationship recording who made the link:
 * - `match`: the entity's name or an alias appears in the memory's text as a whole word. Made by the server,
 *   deterministic, whenever a memory is written or an entity is created or renamed
 * - `model`: the local model named the entity in a memory and the owner approved it (memory-graph-review.js)
 * - `owner`: linked by hand
 *
 * Unlinking never deletes the relationship: it is marked `revokedAt`, so matching does not make it again and the
 * history stays readable. Linking it again by hand clears the mark. Entities are the owner's index over memories,
 * not memories: deleting one removes it and its links, never a memory.
 *
 * Every Cypher label, type and property here is a constant; ids and text go in as parameters.
 */

const crypto = require('crypto')
const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { escapeRegex } = require('../lib/escape-regex')
const { getNeo4jService, onNeo4jConnect } = require('./neo4j-service')

const ENTITY_KINDS = ['person', 'project', 'place', 'organization', 'concept', 'thing']
const MAX_NAME = 80
const MAX_ALIASES = 10
const MIN_KEY = 2
const MAX_LIST = 500
const MAX_SCAN = 5000
const MAX_TIMELINE = 500
const ENTITY_ID = /^ent_[a-f0-9]{12}$/
const LINK_BY = ['match', 'model', 'owner']

const bad = (message) => new HttpError(400, message)
const isEntityId = (id) => typeof id === 'string' && ENTITY_ID.test(id)

// How names and text are compared: compatibility-normalised, lower case, whitespace runs as one space
const normalizeKey = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

// A key appears as a whole word: no letter or digit right before or after it
const keyPattern = (key) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(key)}(?![\\p{L}\\p{N}])`, 'u')

/**
 * Ids of the entities whose name or an alias appears in `text` as a whole word.
 * @param {string} text
 * @param {Array<{id: string, keys: string[]}>} entities
 */
function findMentions(text, entities) {
  const normalized = normalizeKey(text)
  if (!normalized) return []
  return entities
    .filter(e => (e.keys || []).some(key => key.length >= MIN_KEY && normalized.includes(key) && keyPattern(key).test(normalized)))
    .map(e => e.id)
}

const cleanName = (value, field) => {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (!name || name.length > MAX_NAME) throw bad(`${field} must be 1-${MAX_NAME} characters`)
  if (normalizeKey(name).length < MIN_KEY) throw bad(`${field} must have at least ${MIN_KEY} characters`)
  return name
}

/**
 * An entity as the owner sends it -> { name, kind, aliases, keys }. With `partial`, missing fields stay missing.
 * keys: the normalised name and aliases, without repeats; what matching and conflicts compare.
 */
function validateEntity(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('entity must be an object')
  const unknown = Object.keys(body).filter(k => !['name', 'kind', 'aliases'].includes(k))
  if (unknown.length) throw bad(`unknown entity field ${unknown.join(', ')}`)
  const out = {}
  if (!partial || body.name !== undefined) out.name = cleanName(body.name, 'name')
  if (!partial || body.kind !== undefined) {
    const kind = body.kind === undefined ? 'thing' : body.kind
    if (!ENTITY_KINDS.includes(kind)) throw bad(`kind must be one of ${ENTITY_KINDS.join(', ')}`)
    out.kind = kind
  }
  if (!partial || body.aliases !== undefined) {
    const aliases = body.aliases === undefined ? [] : body.aliases
    if (!Array.isArray(aliases) || aliases.length > MAX_ALIASES) throw bad(`aliases must be a list of at most ${MAX_ALIASES} names`)
    out.aliases = [...new Set(aliases.map(a => cleanName(a, 'each alias')))]
  }
  return out
}

const keysOf = ({ name, aliases = [] }) => [...new Set([name, ...aliases].map(normalizeKey))]

const ENTITY_MAP = 'e { .id, .name, .kind, .aliases, .source, createdAt: toString(e.createdAt), updatedAt: toString(e.updatedAt) }'

const STATEMENTS = {
  constraint: 'CREATE CONSTRAINT entity_id IF NOT EXISTS FOR (e:Entity) REQUIRE e.id IS UNIQUE',
  list: `
    MATCH (e:Entity)
    OPTIONAL MATCH (m:Memory)-[r:MENTIONS]->(e) WHERE r.revokedAt IS NULL
    WITH e, count(m) AS mentions, max(m.timestamp) AS lastMentioned
    RETURN ${ENTITY_MAP} AS entity, mentions, toString(lastMentioned) AS lastMentioned
    ORDER BY mentions DESC, toLower(e.name) ASC
    LIMIT $limit`,
  keys: 'MATCH (e:Entity) RETURN e.id AS id, e.keys AS keys',
  get: `MATCH (e:Entity {id: $id}) RETURN ${ENTITY_MAP} AS entity`,
  conflict: `
    MATCH (e:Entity) WHERE e.id <> $id AND any(k IN coalesce(e.keys, []) WHERE k IN $keys)
    RETURN e.id AS id, e.name AS name LIMIT 1`,
  create: `
    CREATE (e:Entity {id: $id})
    SET e.name = $name, e.kind = $kind, e.aliases = $aliases, e.keys = $keys, e.source = $source, e.createdAt = datetime()
    RETURN ${ENTITY_MAP} AS entity`,
  update: `
    MATCH (e:Entity {id: $id})
    SET e.name = $name, e.kind = $kind, e.aliases = $aliases, e.keys = $keys, e.updatedAt = datetime()
    RETURN ${ENTITY_MAP} AS entity`,
  remove: `
    MATCH (e:Entity {id: $id})
    OPTIONAL MATCH (:Memory)-[r:MENTIONS]->(e)
    WITH e, count(r) AS links
    DETACH DELETE e
    RETURN links`,
  // Links made by matching or the model: an existing relationship is kept as it is, so a revoked one stays revoked
  link: `
    MATCH (m:Memory {id: $memoryId})
    UNWIND $entityIds AS entityId
    MATCH (e:Entity {id: entityId})
    MERGE (m)-[r:MENTIONS]->(e)
    ON CREATE SET r.by = $by, r.at = datetime()
    RETURN e.id AS id, r.revokedAt IS NULL AS active`,
  // The owner links by hand: a revoked link becomes active again, now the owner's
  ownerLink: `
    MATCH (m:Memory {id: $memoryId}), (e:Entity {id: $entityId})
    MERGE (m)-[r:MENTIONS]->(e)
    SET r.by = 'owner', r.at = datetime(), r.revokedAt = null
    RETURN e.id AS id`,
  unlink: `
    MATCH (m:Memory {id: $memoryId})-[r:MENTIONS]->(e:Entity {id: $entityId})
    WHERE r.revokedAt IS NULL
    SET r.revokedAt = datetime()
    RETURN count(r) AS revoked`,
  // Candidates for a new or renamed entity's keys; whole-word matching is checked in the server
  scan: `
    MATCH (m:Memory)
    WHERE m.content IS NOT NULL AND any(k IN $keys WHERE toLower(m.content) CONTAINS k)
    RETURN m.id AS id, m.content AS content
    LIMIT $max`,
  memoryText: 'MATCH (m:Memory {id: $memoryId}) RETURN m.content AS content',
  // Every memory linked to an entity, oldest first, with how each link was made (revoked links included, marked)
  timeline: `
    MATCH (m:Memory)-[r:MENTIONS]->(e:Entity {id: $id})
    RETURN m { .*, embedding: null } AS m, r.by AS by, toString(r.at) AS linkedAt, toString(r.revokedAt) AS revokedAt
    ORDER BY m.timestamp ASC, m.id ASC
    LIMIT $limit`,
  // The entities a memory is linked to
  ofMemory: `
    MATCH (m:Memory {id: $memoryId})-[r:MENTIONS]->(e:Entity)
    RETURN ${ENTITY_MAP} AS entity, r.by AS by, toString(r.at) AS linkedAt, toString(r.revokedAt) AS revokedAt
    ORDER BY toLower(e.name)`
}

/**
 * @param {object} deps
 * @param {{read: Function, write: Function, isAvailable: Function}} deps.db
 */
function createMemoryEntities({ db, randomId = () => crypto.randomBytes(6).toString('hex'), log = console.log }) {
  const requireGraph = async () => {
    if (!await db.isAvailable()) throw new HttpError(503, 'Neo4j is not connected: entities need the graph database')
  }

  const assertNoConflict = async (id, keys) => {
    const [clash] = await db.read(STATEMENTS.conflict, { id, keys })
    if (clash) throw new HttpError(409, `"${clash.name}" (${clash.id}) already has that name or alias`)
  }

  const list = async ({ limit = MAX_LIST } = {}) => {
    await requireGraph()
    const rows = await db.read(STATEMENTS.list, { limit: neo4j.int(Math.min(MAX_LIST, limit)) })
    return rows.map(r => ({ ...r.entity, mentions: Number(r.mentions) || 0, lastMentioned: r.lastMentioned || null }))
  }

  const get = async (id) => {
    if (!isEntityId(id)) throw bad('id must be an entity id (ent_ followed by 12 hex digits)')
    await requireGraph()
    const [row] = await db.read(STATEMENTS.get, { id })
    if (!row) throw new HttpError(404, 'Entity not found')
    return row.entity
  }

  // Link every memory whose text names the entity (whole words). Revoked links stay revoked.
  const linkEntity = async (entity) => {
    const keys = keysOf(entity)
    const rows = await db.read(STATEMENTS.scan, { keys, max: neo4j.int(MAX_SCAN) })
    let linked = 0
    for (const row of rows) {
      if (!findMentions(row.content, [{ id: entity.id, keys }]).length) continue
      const result = await db.write(STATEMENTS.link, { memoryId: row.id, entityIds: [entity.id], by: 'match' })
      linked += result.filter(r => r.active).length
    }
    return linked
  }

  /**
   * Create an entity. source: `owner` (made by hand) or `model` (a proposal the owner approved).
   * @returns {Promise<{entity: object, linked: number}>}
   */
  const create = async (body, { source = 'owner' } = {}) => {
    const fields = validateEntity(body)
    await requireGraph()
    const id = `ent_${randomId()}`
    const keys = keysOf(fields)
    await assertNoConflict(id, keys)
    const [row] = await db.write(STATEMENTS.create, { id, ...fields, keys, source })
    log(`🏷️ Created entity ${id} (${fields.kind})`)
    return { entity: row.entity, linked: await linkEntity({ id, ...fields }) }
  }

  const update = async (id, body) => {
    const current = await get(id)
    const fields = { name: current.name, kind: current.kind, aliases: current.aliases || [], ...validateEntity(body, { partial: true }) }
    const keys = keysOf(fields)
    await assertNoConflict(id, keys)
    const [row] = await db.write(STATEMENTS.update, { id, ...fields, keys })
    return { entity: row.entity, linked: await linkEntity({ id, ...fields }) }
  }

  const remove = async (id) => {
    await get(id)
    const [row] = await db.write(STATEMENTS.remove, { id })
    log(`🗑️ Deleted entity ${id} and its ${Number(row?.links) || 0} links (no memory changed)`)
    return { id, links: Number(row?.links) || 0 }
  }

  /**
   * Link a memory to the entities its text names. Called after every memory write; never throws for a graph that
   * is down (resolves 0). A link the owner revoked is not made again.
   */
  const linkMemory = async (memoryId, text) => {
    if (!await db.isAvailable()) return 0
    const entities = await db.read(STATEMENTS.keys)
    if (!entities.length) return 0
    const content = text ?? (await db.read(STATEMENTS.memoryText, { memoryId }))[0]?.content
    const ids = findMentions(content, entities)
    if (!ids.length) return 0
    const rows = await db.write(STATEMENTS.link, { memoryId, entityIds: ids, by: 'match' })
    return rows.filter(r => r.active).length
  }

  // Links the owner approved from the model, or made by hand
  const linkMemories = async (entityId, memoryIds, by) => {
    if (!LINK_BY.includes(by)) throw new Error(`Unknown link maker ${by}`)
    let linked = 0
    for (const memoryId of memoryIds) {
      const rows = by === 'owner'
        ? await db.write(STATEMENTS.ownerLink, { memoryId, entityId })
        : await db.write(STATEMENTS.link, { memoryId, entityIds: [entityId], by })
      linked += rows.length
    }
    return linked
  }

  const ownerLink = async (entityId, memoryId) => {
    await get(entityId)
    const linked = await linkMemories(entityId, [memoryId], 'owner')
    if (!linked) throw new HttpError(404, `Memory ${memoryId} not found`)
    return { entityId, memoryId, linked: true }
  }

  const unlink = async (entityId, memoryId) => {
    await get(entityId)
    const [row] = await db.write(STATEMENTS.unlink, { entityId, memoryId })
    if (!Number(row?.revoked)) throw new HttpError(404, 'That memory has no active link to this entity')
    return { entityId, memoryId, revoked: true }
  }

  /** The entity and every memory linked to it, oldest first (revoked links included, marked). */
  const timeline = async (id, { limit = MAX_TIMELINE } = {}) => {
    const entity = await get(id)
    const rows = await db.read(STATEMENTS.timeline, { id, limit: neo4j.int(Math.min(MAX_TIMELINE, limit)) })
    return { entity, rows }
  }

  const ofMemory = async (memoryId) => (await db.read(STATEMENTS.ofMemory, { memoryId }))
    .map(r => ({ ...r.entity, by: r.by, linkedAt: r.linkedAt, revokedAt: r.revokedAt || null }))

  // An entity whose name or an alias is this name, or null
  const findByName = async (name) => {
    const key = normalizeKey(name)
    const rows = await db.read(STATEMENTS.keys)
    const hit = rows.find(r => (r.keys || []).includes(key))
    return hit ? hit.id : null
  }

  return { list, get, create, update, remove, linkMemory, linkMemories, linkEntity, ownerLink, unlink, timeline, ofMemory, findByName }
}

let instance = null

function getMemoryEntities() {
  if (!instance) instance = createMemoryEntities({ db: getNeo4jService() })
  return instance
}

// On the service that connected (not the shared one), so a second service never touches another database
onNeo4jConnect((service) => service.write(STATEMENTS.constraint)
  .catch(err => console.log(`⚠️ Entity id constraint could not be created: ${err.message}`)))

module.exports = {
  ENTITY_KINDS,
  STATEMENTS,
  normalizeKey,
  findMentions,
  validateEntity,
  keysOf,
  isEntityId,
  createMemoryEntities,
  getMemoryEntities
}
