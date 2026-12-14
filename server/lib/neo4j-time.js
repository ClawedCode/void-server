// A memory's timestamp as one UTC instant in Cypher, whatever form it was stored in, without ever failing a query.
// Memories are written with datetime(), but a timestamp can also be a datetime with an offset (from a peer), a local
// datetime, a date, or a string (an old graph, a restored backup). Cypher's datetime() throws on a string it cannot
// read, and one such memory would fail every query that parses timestamps, so strings are read here by their parts:
// YYYY-MM-DD with an optional THH:MM[:SS[.fff]] and an optional Z, taken as UTC. Any other string (an offset, a typo)
// is null: not dated. Days past the end of a month roll over rather than throw; fractions of a second are dropped.
// (`null IS :: T` is true in Cypher, hence NOT NULL.) Needs Neo4j 5.9 (type predicates);
// the vector index already needs 5.11.

const PLAIN_UTC = '[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])(T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?)?Z?'

/** Cypher for the UTC datetime of `variable`.timestamp, or null when it is missing or cannot be read */
const utcInstant = (variable = 'm') => {
  const ts = `${variable}.timestamp`
  // toString only to satisfy Cypher's type check: the branch runs for strings only
  const text = `toString(${ts})`
  const part = (start, length) => `coalesce(toIntegerOrNull(substring(${text}, ${start}, ${length})), 0)`
  return `CASE
    WHEN ${ts} IS :: ZONED DATETIME NOT NULL OR ${ts} IS :: LOCAL DATETIME NOT NULL
      THEN datetime({datetime: ${ts}, timezone: 'UTC'})
    WHEN ${ts} IS :: DATE NOT NULL THEN datetime({date: ${ts}, timezone: 'UTC'})
    WHEN ${ts} IS :: STRING NOT NULL AND ${text} =~ '${PLAIN_UTC}' THEN
      datetime({year: ${part(0, 4)}, month: ${part(5, 2)}, day: 1, timezone: 'UTC'})
      + duration({days: ${part(8, 2)} - 1, hours: ${part(11, 2)}, minutes: ${part(14, 2)}, seconds: ${part(17, 2)}})
  END`
}

module.exports = { utcInstant, PLAIN_UTC }
