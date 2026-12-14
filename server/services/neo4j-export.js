/**
 * Neo4j JSON export and restore, used by the backup service.
 *
 * An export is one JSON object: `metadata` plus one array per node label and per relationship type
 * below. Node rows are the node's properties; relationship rows are the relationship's properties
 * plus the two endpoint keys named in the section. Restores MERGE nodes on their key property
 * first, then relationships between them, so restoring twice is harmless. Exports written before
 * version 1.2 only have the users/memories/conversations/interactions/mentions/relations sections, and
 * exports before 1.3 have no entities, entity mentions, supersessions or contradictions (ADR 0021);
 * missing sections restore as empty.
 *
 * Every label and type here is a constant: none comes from the backup file.
 */

const { toNumber: toNeo4jNumber } = require('../lib/neo4j-number');

const EXPORT_VERSION = '1.3';

// A memory's embedding is restored together with the model that made it. A row from before models were
// recorded (an embedding, no embeddingModel) clears the model the node has, so `SET n += $props` never keeps
// a newer model's name on the older vector.
const memoryProps = (props) => ('embedding' in props && !('embeddingModel' in props) ? { ...props, embeddingModel: null } : props);

// key: section name in the export; label: node label; id: the property a restore MERGEs on; props: what a
// row is written as (default: the row).
const NODE_SECTIONS = [
  { key: 'users', label: 'User', id: 'handle' },
  { key: 'memories', label: 'Memory', id: 'id', order: 'n.timestamp DESC', props: memoryProps },
  { key: 'conversations', label: 'Conversation', id: 'id' },
  { key: 'federationPeers', label: 'FederationPeer', id: 'serverId' },
  { key: 'contributors', label: 'Contributor', id: 'serverId' },
  { key: 'voters', label: 'Voter', id: 'serverId' },
  { key: 'memorySyncStates', label: 'MemorySyncState', id: 'peerId' },
  { key: 'entities', label: 'Entity', id: 'id' }
];

// from/to: [label, key property, field the row stores it in].
const RELATIONSHIP_SECTIONS = [
  { key: 'interactions', type: 'INTERACTED_WITH', from: ['User', 'handle', 'from'], to: ['User', 'handle', 'to'] },
  { key: 'mentions', type: 'MENTIONS', from: ['Memory', 'id', 'memoryId'], to: ['User', 'handle', 'userHandle'] },
  { key: 'relations', type: 'RELATES_TO', from: ['Memory', 'id', 'fromId'], to: ['Memory', 'id', 'toId'] },
  { key: 'citations', type: 'CITES', from: ['Memory', 'id', 'fromId'], to: ['Memory', 'id', 'toId'] },
  { key: 'trusts', type: 'TRUSTS', from: ['FederationPeer', 'serverId', 'fromServerId'], to: ['FederationPeer', 'serverId', 'toServerId'] },
  { key: 'shares', type: 'SHARED', from: ['Contributor', 'serverId', 'serverId'], to: ['Memory', 'id', 'memoryId'] },
  { key: 'votes', type: 'VOTED', from: ['Voter', 'serverId', 'voterId'], to: ['Memory', 'id', 'memoryId'] },
  { key: 'entityMentions', type: 'MENTIONS', from: ['Memory', 'id', 'memoryId'], to: ['Entity', 'id', 'entityId'] },
  { key: 'supersessions', type: 'SUPERSEDES', from: ['Memory', 'id', 'fromId'], to: ['Memory', 'id', 'toId'] },
  { key: 'contradictions', type: 'CONTRADICTS', from: ['Memory', 'id', 'fromId'], to: ['Memory', 'id', 'toId'] }
];

const SECTION_KEYS = [...NODE_SECTIONS, ...RELATIONSHIP_SECTIONS].map(s => s.key);

const toNumber = (val) => toNeo4jNumber(val, 0);

// Neo4j Integer, BigInt and temporal values to plain JSON values (temporals become ISO strings).
function normalizeProperties(obj) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'bigint') return Number(obj);
  if (typeof obj !== 'object') return obj;

  // Neo4j Integer
  if ('low' in obj && 'high' in obj && Object.keys(obj).length === 2) return toNumber(obj);

  // Neo4j Date / DateTime
  if ('year' in obj && 'month' in obj && 'day' in obj) {
    const [year, month, day, hour, minute, second] = ['year', 'month', 'day', 'hour', 'minute', 'second'].map(k => toNumber(obj[k]));
    return new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString();
  }

  if (Array.isArray(obj)) return obj.map(normalizeProperties);

  return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, normalizeProperties(value)]));
}

const nodeQuery = ({ label, id, order }) => `MATCH (n:${label}) RETURN n ORDER BY ${order || `n.${id}`}`;

const relationshipQuery = ({ type, from: [fromLabel, fromId], to: [toLabel, toId] }) => `
  MATCH (a:${fromLabel})-[r:${type}]->(b:${toLabel})
  RETURN a.${fromId} AS fromKey, b.${toId} AS toKey, properties(r) AS props`;

/**
 * Reads the whole graph into an export object. Any failed query rejects: a partial export must
 * never pass for a complete one.
 */
async function exportGraph(neo4j) {
  const data = { metadata: { exportedAt: new Date().toISOString(), version: EXPORT_VERSION } };

  for (const section of NODE_SECTIONS) {
    const rows = await neo4j.read(nodeQuery(section));
    data[section.key] = rows.map(r => normalizeProperties(r.n.properties));
  }

  for (const section of RELATIONSHIP_SECTIONS) {
    const rows = await neo4j.read(relationshipQuery(section));
    data[section.key] = rows.map(r => ({
      ...normalizeProperties(r.props || {}),
      [section.from[2]]: r.fromKey,
      [section.to[2]]: r.toKey
    }));
  }

  return data;
}

// Row counts per section of an export (0 for sections an older export lacks).
const countSections = (data) => Object.fromEntries(SECTION_KEYS.map(key => [key, Array.isArray(data[key]) ? data[key].length : 0]));

/**
 * Writes an export back with MERGE. A row that fails is recorded in errors and the rest go on.
 * Resolves { stats: { <section>: rows restored }, errors: [message] }.
 */
async function restoreGraph(neo4j, data, { clearExisting = false, log = () => {} } = {}) {
  const stats = Object.fromEntries(SECTION_KEYS.map(key => [key, 0]));
  const errors = [];

  // Counts a row once the query returned a record (a relationship whose ends are missing returns none)
  const writeRow = (key, cypher, params, describe) => neo4j.write(cypher, params).then(
    (records) => { if (records.length) stats[key]++; },
    err => { errors.push(`${describe}: ${err.message}`); }
  );
  const rowsOf = (key) => (Array.isArray(data[key]) ? data[key] : []);

  if (clearExisting) {
    log('Clearing existing data...');
    await neo4j.write('MATCH (n) DETACH DELETE n').catch(err => errors.push(`Failed to clear data: ${err.message}`));
  }

  for (const { key, label, id, props: propsOf = (row) => row } of NODE_SECTIONS) {
    const rows = rowsOf(key);
    if (rows.length) log(`Restoring ${rows.length} ${key}...`);
    for (const row of rows) {
      await writeRow(key, `MERGE (n:${label} {${id}: $id}) SET n += $props RETURN 1 AS ok`, { id: row[id], props: propsOf(row) }, `${label} ${row[id]}`);
    }
  }

  for (const section of RELATIONSHIP_SECTIONS) {
    const { key, type, from: [fromLabel, fromId, fromField], to: [toLabel, toId, toField] } = section;
    const rows = rowsOf(key);
    if (rows.length) log(`Restoring ${rows.length} ${key}...`);
    for (const row of rows) {
      const { [fromField]: from, [toField]: to, ...props } = row;
      await writeRow(key, `
        MATCH (a:${fromLabel} {${fromId}: $from})
        MATCH (b:${toLabel} {${toId}: $to})
        MERGE (a)-[r:${type}]->(b)
        SET r += $props
        RETURN 1 AS ok
      `, { from, to, props }, `${type} ${from}->${to}`);
    }
  }

  return { stats, errors };
}

module.exports = { SECTION_KEYS, normalizeProperties, exportGraph, restoreGraph, countSections };
