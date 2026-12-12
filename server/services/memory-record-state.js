// What a memory's record state means for recall. Pure: no services, so the memory, query, inbox and MCP modules
// can all share it without a require cycle.

// The memory source of a memory imported from someone else's published record (the inbox's label for its
// `record` kind). An imported memory is recognised by this source alone.
const RECORD_SOURCE = 'record'

// True for an imported memory whose record its author withdrew, unless the owner chose to keep it: such a memory
// is left out of recall. Takes a mapped memory (`m.record.withdrawnAt`, `m.record.kept`) or raw node properties
// (`recordWithdrawnAt`, `recordKeptAt`).
const isWithdrawnImport = (m) => {
  if (!m || m.source !== RECORD_SOURCE) return false
  const withdrawnAt = m.record?.withdrawnAt || m.recordWithdrawnAt
  const kept = m.record?.kept || m.recordKeptAt
  return Boolean(withdrawnAt) && !kept
}

module.exports = { RECORD_SOURCE, isWithdrawnImport }
