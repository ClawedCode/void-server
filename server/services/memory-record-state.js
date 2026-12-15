// What a memory's source and record state mean for recall, export and edits. Pure: no services, so the memory,
// query, inbox, federation and MCP modules can all share it without a require cycle.

// The memory source of a memory imported from someone else's published record (the inbox's label for its
// `record` kind). An imported memory is recognised by this source alone, so only importing a record sets it and
// an update never changes it (memory-service.updateMemory).
const RECORD_SOURCE = 'record'
// The scope prefix of a canon's records (memory-scope.js); repeated here so this module stays free of requires
const CANON_PREFIX = 'canon:'

// Memory sources written by someone other than the owner or the owner's own model: the inbox's labels for its
// federation, marketplace and record kinds, `web` for text a plugin fetched from the web (the knowledge plugin's
// reference sources, kept in the plugin's own scope) and `calendar-import` for an event from a calendar file someone
// else wrote that the owner turned into a memory (the calendar plugin). Such a memory is untrusted data when it reaches a model
// (memory-query-service.formatMemoriesForPrompt, memory tool provenance), is never exported to peers as this
// server's own (memory-sync-service.exportMemories), and its source cannot be changed by an update.
const WEB_SOURCE = 'web'
const CALENDAR_IMPORT_SOURCE = 'calendar-import'
const UNTRUSTED_SOURCES = new Set(['federation', 'marketplace', RECORD_SOURCE, WEB_SOURCE, CALENDAR_IMPORT_SOURCE])
const isUntrustedSource = (source) => UNTRUSTED_SOURCES.has(source)

// True for an imported memory whose record its author withdrew, unless the owner chose to keep it, and for one in a
// canon's scope that the canon no longer lists (`canonRemovedAt`, ADR 0028; moving it to another scope adopts it):
// such a memory is left out of recall. Takes a mapped memory (`m.record.withdrawnAt`, `m.record.kept`) or raw node
// properties (`recordWithdrawnAt`, `recordKeptAt`).
const isWithdrawnImport = (m) => {
  if (!m || m.source !== RECORD_SOURCE) return false
  const withdrawnAt = m.record?.withdrawnAt || m.recordWithdrawnAt
  const kept = m.record?.kept || m.recordKeptAt
  const removedFromCanon = Boolean(m.canonRemovedAt) && typeof m.scope === 'string' && m.scope.startsWith(CANON_PREFIX)
  return (Boolean(withdrawnAt) && !kept) || removedFromCanon
}

// The id prefix of a memory Restore to graph writes for an own record (`mem_rec_<root CID>`, record-service). It is
// reserved: a proposed memory never keeps an id with it (memory-inbox), so a restore can tell its own memory apart.
const RESTORED_ID_PREFIX = 'mem_rec_'
const isRestoredId = (id) => typeof id === 'string' && id.startsWith(RESTORED_ID_PREFIX)

const CYPHER_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/
const checkVariable = (variable) => {
  if (!CYPHER_VARIABLE.test(variable)) throw new Error(`Not a Cypher variable: ${variable}`)
  return variable
}

// Cypher predicate true for a node that is not a withdrawn import (isWithdrawnImport in the query), so a recall
// query leaves those out where it filters. A node without a source is never one. Results are still checked with
// isWithdrawnImport.
const notWithdrawnImport = (variable) => {
  const v = checkVariable(variable)
  return `NOT (coalesce(${v}.source, '') = '${RECORD_SOURCE}' AND ((${v}.recordWithdrawnAt IS NOT NULL AND ${v}.recordKeptAt IS NULL) OR (${v}.canonRemovedAt IS NOT NULL AND coalesce(${v}.scope, '') STARTS WITH '${CANON_PREFIX}')))`
}

// Cypher predicate true for this server's own memory (no untrusted source): what may leave the server as its own
// (federation export, IPFS pinning, the marketplace top list). A node without a source is an own memory.
const OWN_SOURCE = (variable) =>
  `NOT coalesce(${checkVariable(variable)}.source, '') IN [${[...UNTRUSTED_SOURCES].map(s => `'${s}'`).join(', ')}]`

module.exports = { RECORD_SOURCE, WEB_SOURCE, CALENDAR_IMPORT_SOURCE, UNTRUSTED_SOURCES, isUntrustedSource, isWithdrawnImport, notWithdrawnImport, OWN_SOURCE, RESTORED_ID_PREFIX, isRestoredId }
