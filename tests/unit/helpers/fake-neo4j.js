// An in-memory stand-in for the Neo4j service, enough for the JSON export and restore:
// read() answers the export queries from `nodes` ({ Label: [props] }) and `rels`
// ({ TYPE: [[fromKey, toKey, props]] }, or 'TYPE>Label' for the rows of a type that end at that label, when one
// type links to several labels); write() records every call.
const fakeNeo4j = ({ available = true, nodes = {}, rels = {}, failRead = null, failWrite = null, readDelay = 0 } = {}) => {
  const neo4j = {
    reads: [],
    writes: [],
    closed: 0,
    isAvailable: async () => available,
    close: async () => { neo4j.closed++ },
    read: async (cypher) => {
      neo4j.reads.push(cypher)
      if (readDelay) await new Promise(resolve => setTimeout(resolve, readDelay))
      if (failRead && cypher.includes(failRead)) throw new Error(`read failed: ${failRead}`)
      const rel = cypher.match(/\[r:([A-Z_]+)\]->\(b:(\w+)\)/)
      if (rel) return (rels[`${rel[1]}>${rel[2]}`] || rels[rel[1]] || []).map(([fromKey, toKey, props]) => ({ fromKey, toKey, props }))
      const node = cypher.match(/MATCH \(n:(\w+)\)/)
      return (nodes[node[1]] || []).map(properties => ({ n: { properties } }))
    },
    write: async (cypher, params) => {
      neo4j.writes.push({ cypher, params })
      if (failWrite && cypher.includes(failWrite)) throw new Error(`write failed: ${failWrite}`)
      return [{ ok: 1 }]
    }
  }
  return neo4j
}

module.exports = { fakeNeo4j }
