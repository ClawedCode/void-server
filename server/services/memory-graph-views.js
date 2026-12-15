/**
 * Memory graph views for the Visualization tab: the timeline of how the graph grew and changed, topic clusters
 * over the local embeddings, and the shortest relationship path between two memories. Every answer is bounded
 * (bucket, event, memory and depth caps) and none carries an embedding or a memory's whole text.
 *
 * - Timeline: memories created per day, week, month or year and category, plus the changes recorded since:
 *   published records, their patches (each one supersedes the version it replaces), withdrawals and notes from the
 *   record log, and Hygiene merges. Record events are dated when they reached this server.
 * - Clusters: spherical k-means over the embeddings of the newest memories (the graph's set), each cluster named by
 *   the tags, or failing those the words, that set it apart from the rest.
 * - Path: Neo4j's shortest path over RELATES_TO and MENTIONS between two memories, at most 8 steps.
 * - Overview: every memory grouped by category or by period (month, or year when there are too many months), with
 *   the RELATES_TO links between groups: the level of detail above a graph larger than one view holds. Each group
 *   carries the scope (memory-graph-scope) that opens its memories in the explorer and the clusters.
 */
const crypto = require('crypto')
const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { toNumber } = require('../lib/neo4j-number')
const { parseLimit } = require('../lib/pagination')
const { kmeans } = require('../lib/kmeans')
const { getNeo4jService } = require('./neo4j-service')
const { neo4jDateToISO } = require('./memory-service')
const { resolveLineage } = require('./federation/records/record-lineage')
const { verifyRecord } = require('./federation/records/record-format')
const { parseGraphScope, scopeWhere, scopeKey, single, parseDay, CATEGORY, UNCATEGORIZED, MAX_CATEGORY_LENGTH } = require('./memory-graph-scope')
const { utcInstant } = require('../lib/neo4j-time')

const PREVIEW_LENGTH = 200
const EVENT_PREVIEW_LENGTH = 120
const MAX_BUCKETS = 400
const MAX_EVENTS = 200
const MAX_RECORDED_MEMORIES = 10000
const MAX_MERGE_EVENTS = 5000
const UNITS = ['day', 'week', 'month', 'year']
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_ID_LENGTH = 200
const DEFAULT_CLUSTER_MEMORIES = 2000
const MAX_CLUSTER_MEMORIES = 5000
const MIN_K = 2
const MAX_K = 24
const AUTO_MAX_K = 12
const MAX_CACHED_CLUSTERINGS = 8
const MIN_CLUSTER_MEMORIES = 4
const OVERVIEW_BY = ['category', 'period']
const MAX_OVERVIEW_GROUPS = 120
const MAX_OVERVIEW_LINKS = 2000
// Group-pair rows read for the overview's links, the largest first
const MAX_LINK_ROWS = 20000
const DEFAULT_PATH_DEPTH = 6
const MAX_PATH_DEPTH = 8
const LABEL_TERMS = 3
const SAMPLE_SIZE = 3

const bad = (message) => new HttpError(400, message)
const offline = (what) => new HttpError(503, `Neo4j is not connected: ${what} needs the graph database`)

// ---------- query parsing (throws HttpError 400) ----------

const parseTimelineQuery = (query = {}) => {
  const bucket = single(query, 'bucket') ?? 'auto'
  if (bucket !== 'auto' && !UNITS.includes(bucket)) throw bad(`bucket must be auto, ${UNITS.join(', ')}`)
  const from = parseDay(single(query, 'from'), 'from')
  const to = parseDay(single(query, 'to'), 'to')
  if (from && to && from >= to) throw bad('from must be before to')
  return { bucket, from, to }
}

const parseIntIn = (raw, key, min, max) => {
  if (raw === undefined) return undefined
  if (!/^\d{1,6}$/.test(raw) || Number(raw) < min || Number(raw) > max) throw bad(`${key} must be an integer from ${min} to ${max}`)
  return Number(raw)
}

const parseClusterQuery = (query = {}) => {
  const k = single(query, 'k')
  return {
    k: k === undefined || k === 'auto' ? null : parseIntIn(k, 'k', MIN_K, MAX_K),
    limit: parseLimit(query.limit, { fallback: DEFAULT_CLUSTER_MEMORIES, max: MAX_CLUSTER_MEMORIES }),
    scope: parseGraphScope(query)
  }
}

const parseOverviewQuery = (query = {}) => {
  const by = single(query, 'by') ?? 'category'
  if (!OVERVIEW_BY.includes(by)) throw bad(`by must be ${OVERVIEW_BY.join(' or ')}`)
  return { by }
}

const parseMemoryId = (raw, key) => {
  if (raw === undefined) throw bad(`${key} must be a memory id`)
  if (raw.length > MAX_ID_LENGTH) throw bad(`${key} must be a memory id of at most ${MAX_ID_LENGTH} characters`)
  return raw
}

const parsePathQuery = (query = {}) => {
  const from = parseMemoryId(single(query, 'from'), 'from')
  const to = parseMemoryId(single(query, 'to'), 'to')
  if (from === to) throw bad('from and to must be two different memories')
  const maxDepth = parseIntIn(single(query, 'maxDepth'), 'maxDepth', 1, MAX_PATH_DEPTH) ?? DEFAULT_PATH_DEPTH
  return { from, to, maxDepth }
}

// ---------- calendar buckets (UTC days as YYYY-MM-DD) ----------

const dayDate = (day) => new Date(`${day}T00:00:00Z`)
const dayOf = (date) => date.toISOString().slice(0, 10)

// The first day of the bucket that holds `day`; weeks start on Monday (ISO)
const bucketStart = (day, unit) => {
  if (unit === 'day') return day
  if (unit === 'month') return `${day.slice(0, 7)}-01`
  if (unit === 'year') return `${day.slice(0, 4)}-01-01`
  const date = dayDate(day)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return dayOf(date)
}

// The first day of the next bucket, or null past year 9999 (dates here have four-digit years: the last bucket of
// 9999 has no end)
const nextBucket = (start, unit) => {
  const date = dayDate(start)
  if (unit === 'day') date.setUTCDate(date.getUTCDate() + 1)
  else if (unit === 'week') date.setUTCDate(date.getUTCDate() + 7)
  else if (unit === 'month') date.setUTCMonth(date.getUTCMonth() + 1)
  else date.setUTCFullYear(date.getUTCFullYear() + 1)
  return date.getUTCFullYear() > 9999 ? null : dayOf(date)
}

const bucketCount = (first, last, unit) => {
  const a = dayDate(bucketStart(first, unit))
  const b = dayDate(bucketStart(last, unit))
  if (unit === 'day') return Math.round((b - a) / 86400000) + 1
  if (unit === 'week') return Math.round((b - a) / (7 * 86400000)) + 1
  if (unit === 'month') return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1
  return b.getUTCFullYear() - a.getUTCFullYear() + 1
}

// auto: days up to about three months, weeks up to two years, then months. A unit that would make more than
// MAX_BUCKETS buckets moves up to the next one.
const chooseUnit = (first, last, requested) => {
  const span = bucketCount(first, last, 'day')
  let unit = requested !== 'auto' ? requested : span <= 92 ? 'day' : span <= 731 ? 'week' : 'month'
  while (unit !== 'year' && bucketCount(first, last, unit) > MAX_BUCKETS) unit = UNITS[UNITS.indexOf(unit) + 1]
  return unit
}

// Timeline events of the records of every root a memory points at, as the lineage accepts them: the root and the
// patches of its author (current or superseded), the author's withdrawal and the notes, which anyone may sign and
// carry their signer. A patch or withdrawal signed by anyone else, or a patch signed after the withdrawal, is held in
// the store but changes nothing, so it is not shown. `entries` are the store's log entries (dated when each record
// reached this server); `recordOf(cid)` gives a held record, or null when it cannot be read.
const recordEvents = (entries, recordOf, recorded) => {
  const byRoot = new Map()
  for (const row of recorded) if (!byRoot.has(row.root)) byRoot.set(row.root, row)
  const groups = new Map()
  for (const entry of entries) {
    const root = entry.kind === 'publish' ? entry.cid : entry.root
    if (!byRoot.has(root) || typeof entry.at !== 'string') continue
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(entry)
  }
  const events = []
  for (const [root, group] of groups) {
    const items = group.flatMap((entry) => {
      const record = recordOf(entry.cid)
      return record ? [{ cid: entry.cid, record }] : []
    })
    if (!items.some((item) => item.cid === root && item.record.kind === 'publish')) continue
    const lineage = resolveLineage(root, items, recordOf)
    const memory = byRoot.get(root)
    const arrived = new Map(group.map((entry) => [entry.cid, entry.at]))
    const event = (cid, kind, extra) => ({
      at: arrived.get(cid), kind, memoryId: memory.id, category: memory.category, preview: memory.preview, root, cid,
      ...(memory.imported ? { imported: true } : {}), ...extra
    })
    for (const { cid, record, status } of lineage.versions) {
      events.push(cid === root ? event(cid, 'publish', { status }) : event(cid, 'patch', { status, replaces: record.target }))
    }
    if (lineage.withdrawn) events.push(event(lineage.withdrawn.cid, 'withdraw'))
    for (const { cid, record } of lineage.annotations) {
      events.push(event(cid, 'note', { author: record.author, byAuthor: record.author === lineage.author }))
    }
  }
  return events
}

/**
 * Pure: buckets and events for the timeline. `days` is [{ day, category, count }] over every memory; `events`
 * [{ at, kind, ... }]. Range filters are inclusive from, exclusive to.
 */
const buildTimeline = ({ days, events, bucket = 'auto', from = null, to = null }) => {
  const inRange = (day) => (!from || day >= from) && (!to || day < to)
  const shown = days.filter((d) => DAY.test(d.day) && inRange(d.day))
  const shownEvents = events.filter((e) => DAY.test(e.at.slice(0, 10)) && inRange(e.at.slice(0, 10)))
  const before = from ? days.filter((d) => DAY.test(d.day) && d.day < from).reduce((sum, d) => sum + d.count, 0) : 0
  const allDays = [...shown.map((d) => d.day), ...shownEvents.map((e) => e.at.slice(0, 10))].sort()
  const sortedEvents = shownEvents.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  const base = { bucket: bucket === 'auto' ? 'day' : bucket, from, to, before, total: 0, buckets: [], events: [], eventsTotal: 0, clipped: false }
  if (!allDays.length) return base

  let first = allDays[0]
  const last = allDays[allDays.length - 1]
  const unit = chooseUnit(first, last, bucket)
  let clipped = false
  if (bucketCount(first, last, unit) > MAX_BUCKETS) {
    // Only years are left: keep the newest MAX_BUCKETS of them
    first = `${String(Number(last.slice(0, 4)) - MAX_BUCKETS + 1).padStart(4, '0')}-01-01`
    clipped = true
  }

  const buckets = []
  const index = new Map()
  for (let start = bucketStart(first, unit); start !== null && start <= last; start = nextBucket(start, unit)) {
    index.set(start, buckets.length)
    buckets.push({ start, end: nextBucket(start, unit), total: 0, categories: {}, events: {} })
  }
  let total = 0
  let olderThanFirst = 0
  for (const { day, category, count } of shown) {
    const at = index.get(bucketStart(day, unit))
    if (at === undefined) {
      olderThanFirst += count
      continue
    }
    const b = buckets[at]
    b.total += count
    b.categories[category] = (b.categories[category] || 0) + count
    total += count
  }
  for (const event of shownEvents) {
    const at = index.get(bucketStart(event.at.slice(0, 10), unit))
    if (at !== undefined) buckets[at].events[event.kind] = (buckets[at].events[event.kind] || 0) + 1
  }
  return {
    ...base,
    bucket: unit,
    before: before + olderThanFirst,
    total,
    buckets,
    events: sortedEvents.slice(0, MAX_EVENTS),
    eventsTotal: sortedEvents.length,
    clipped
  }
}

// ---------- cluster labels ----------

const STOPWORDS = new Set(('about above after again against also among because been before being below between both ' +
  'cannot could does doing down during each even every from further have having here into itself just like made make ' +
  'many more most much must never only other ours over same should since some such than that their theirs them then ' +
  'there these they this those through under until upon very want were what when where which while whom will with ' +
  'within without would your yours memory memories user users said says thing things something').split(' '))

const wordsOf = (text) => [...new Set(String(text || '').toLowerCase().match(/[\p{L}][\p{L}\p{N}-]{3,}/gu) || [])]
  .filter((w) => !STOPWORDS.has(w))
const tagsOf = (tags) => [...new Set((Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))]

// The terms that set a group apart: how much more often a term appears in the group than overall, weighted by how
// often it appears in the group. A term in fewer than two members (or a quarter of a small group) does not count.
const distinctiveTerms = (groups, termsOf) => {
  const overall = new Map()
  let total = 0
  for (const members of groups) {
    for (const member of members) {
      total++
      for (const term of termsOf(member)) overall.set(term, (overall.get(term) || 0) + 1)
    }
  }
  return groups.map((members) => {
    const inGroup = new Map()
    for (const member of members) for (const term of termsOf(member)) inGroup.set(term, (inGroup.get(term) || 0) + 1)
    const minimum = Math.max(2, Math.ceil(members.length * 0.05))
    return [...inGroup]
      .filter(([, count]) => count >= minimum)
      .map(([term, count]) => ({ term, count, score: (count / members.length) * Math.log(total / overall.get(term)) }))
      .filter((t) => t.score > 0)
      .sort((a, b) => b.score - a.score || b.count - a.count || (a.term < b.term ? -1 : 1))
      .slice(0, LABEL_TERMS)
  })
}

const autoK = (n) => Math.max(MIN_K, Math.min(AUTO_MAX_K, Math.round(Math.sqrt(n / 2))))

/**
 * Pure apart from k-means: topic clusters of `rows` ({ id, category, tags, preview, embedding, model }). Vectors of
 * two models do not compare, so only embeddings of the most common model and size are clustered (the rest wait for
 * Hygiene → Re-embed); a memory without a recorded model counts as its size's. Memories left out are counted as
 * unclustered.
 */
const clusterRows = async (rows, { k = null } = {}) => {
  const spaceOf = (row) => (Array.isArray(row.embedding) && row.embedding.length ? `${row.embedding.length}:${row.model || ''}` : null)
  const spaces = new Map()
  for (const row of rows) {
    const space = spaceOf(row)
    if (space) spaces.set(space, (spaces.get(space) || 0) + 1)
  }
  const space = [...spaces].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null
  const embedded = space ? rows.filter((r) => spaceOf(r) === space) : []
  const dimension = space ? Number(space.split(':')[0]) : null
  const model = space ? space.slice(space.indexOf(':') + 1) || null : null
  const unclustered = rows.length - embedded.length
  if (embedded.length < MIN_CLUSTER_MEMORIES) {
    return { k: 0, dimension, model, considered: rows.length, clustered: 0, unclustered, clusters: [], assignments: {}, note: 'too-few-embedded' }
  }

  const clusterCount = Math.min(k ?? autoK(embedded.length), embedded.length)
  const result = await kmeans(embedded.map((r) => r.embedding), clusterCount, { seed: 7 })
  const groups = Array.from({ length: clusterCount }, () => [])
  embedded.forEach((row, i) => groups[result.assignments[i]].push({ row, similarity: result.similarity[i] }))

  const tagTerms = distinctiveTerms(groups.map((g) => g.map((m) => m.row)), (row) => tagsOf(row.tags))
  const wordTerms = distinctiveTerms(groups.map((g) => g.map((m) => m.row)), (row) => wordsOf(row.preview))
  const clusters = groups
    .map((members, index) => {
      const categories = {}
      for (const { row } of members) categories[row.category || 'uncategorized'] = (categories[row.category || 'uncategorized'] || 0) + 1
      const topCategory = Object.entries(categories).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0]
      const terms = tagTerms[index].length ? tagTerms[index] : wordTerms[index]
      const cohesion = members.length ? members.reduce((sum, m) => sum + m.similarity, 0) / members.length : 0
      return {
        index,
        size: members.length,
        label: terms.length ? terms.map((t) => t.term).join(' · ') : topCategory || 'unlabelled',
        terms: terms.map(({ term, count }) => ({ term, count })),
        termSource: tagTerms[index].length ? 'tags' : wordTerms[index].length ? 'words' : 'category',
        categories,
        cohesion: Math.round(cohesion * 1000) / 1000,
        sample: [...members].sort((a, b) => b.similarity - a.similarity).slice(0, SAMPLE_SIZE)
          .map(({ row }) => ({ id: row.id, category: row.category, preview: row.preview }))
      }
    })
    .filter((c) => c.size > 0)
    .sort((a, b) => b.size - a.size || a.index - b.index)

  // Clusters are numbered by size, largest first
  const renumber = new Map(clusters.map((c, i) => [c.index, i]))
  const assignments = {}
  embedded.forEach((row, i) => { assignments[row.id] = renumber.get(result.assignments[i]) })
  return {
    k: clusters.length,
    dimension,
    model,
    considered: rows.length,
    clustered: embedded.length,
    unclustered,
    clusters: clusters.map(({ index: _index, ...c }, i) => ({ id: i, ...c })),
    assignments,
    iterations: result.iterations
  }
}

const cosine = (a, b) => {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return null
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return aa && bb ? Math.round((ab / Math.sqrt(aa * bb)) * 1000) / 1000 : null
}

// ---------- overview ----------

// The scope that opens a period group (a month key YYYY-MM or a year key YYYY); the last period of year 9999 is open
// ended, since a scope's dates have four-digit years
const periodScope = (key) => {
  const pad = (n, width) => String(n).padStart(width, '0')
  const [year, month] = key.split('-').map(Number)
  if (key.length === 4) return { category: null, from: `${key}-01-01`, to: year < 9999 ? `${pad(year + 1, 4)}-01-01` : null }
  const next = month < 12 ? `${pad(year, 4)}-${pad(month + 1, 2)}-01` : year < 9999 ? `${pad(year + 1, 4)}-01-01` : null
  return { category: null, from: `${key}-01`, to: next }
}

const PERIOD_KEY = /^\d{4}(-\d{2})?$/

// Month rows folded into year rows
const foldYears = (months) => {
  const years = new Map()
  const undated = []
  for (const r of months) {
    if (typeof r.key !== 'string' || !PERIOD_KEY.test(r.key)) {
      undated.push(r)
      continue
    }
    const key = r.key.slice(0, 4)
    const year = years.get(key) ?? { key, count: 0, first: null, last: null }
    year.count += toNumber(r.count, 0)
    if (r.first && (!year.first || r.first < year.first)) year.first = r.first
    if (r.last && (!year.last || r.last > year.last)) year.last = r.last
    years.set(key, year)
  }
  return [...years.values(), ...undated]
}

/**
 * Pure: the overview from group rows ({ key, count, first, last }) and link rows ({ x, y, count }: RELATES_TO from a
 * memory of group x to one of group y). Categories keep the MAX_OVERVIEW_GROUPS largest that open (at most
 * MAX_CATEGORY_LENGTH characters), the rest counted in `others`; periods are already at most that many (newest kept),
 * and rows with no readable period are counted as `undated`. Links are folded both ways, only between kept groups, largest
 * first, at most MAX_OVERVIEW_LINKS; links within a group count as its `internal`.
 */
const buildOverview = ({ by, unit = null, groupRows, linkRows }) => {
  // Cypher writes a UTC datetime as ...Z[UTC]; ISO 8601 ends at the Z
  const iso = (value) => (typeof value === 'string' ? value.replace(/\[[^\]]*\]$/, '') : null)
  const all = groupRows.map((r) => ({ key: r.key, count: toNumber(r.count, 0), first: iso(r.first), last: iso(r.last) }))
  // A group is offered only when its scope opens: a period with a four-digit year, a category the scope accepts
  const opens = (r) => typeof r.key === 'string' && (by === 'period' ? PERIOD_KEY.test(r.key) : r.key.length <= MAX_CATEGORY_LENGTH)
  const rows = all.filter((r) => r.count > 0 && opens(r))
  const unopened = all.filter((r) => r.count > 0 && !opens(r))
  const ordered = by === 'period' ? rows.sort((a, b) => (a.key < b.key ? 1 : -1)) : rows.sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1))
  const kept = ordered.slice(0, MAX_OVERVIEW_GROUPS)
  const left = [...ordered.slice(MAX_OVERVIEW_GROUPS), ...(by === 'category' ? unopened : [])]
  if (by === 'period') kept.reverse() // oldest first
  const groups = kept.map((r) => ({
    id: r.key,
    count: r.count,
    first: r.first,
    last: r.last,
    internal: 0,
    scope: by === 'period' ? periodScope(r.key) : { category: r.key, from: null, to: null }
  }))
  const byId = new Map(groups.map((g) => [g.id, g]))
  const pairs = new Map()
  for (const row of linkRows) {
    const count = toNumber(row.count, 0)
    if (!byId.has(row.x) || !byId.has(row.y) || count <= 0) continue
    if (row.x === row.y) {
      byId.get(row.x).internal += count
      continue
    }
    const [source, target] = row.x < row.y ? [row.x, row.y] : [row.y, row.x]
    const key = `${source}\u0000${target}`
    const link = pairs.get(key) ?? { source, target, count: 0 }
    link.count += count
    pairs.set(key, link)
  }
  const links = [...pairs.values()].sort((a, b) => b.count - a.count || (a.source < b.source ? -1 : 1))
  return {
    by,
    unit,
    total: all.reduce((sum, r) => sum + r.count, 0),
    groups,
    links: links.slice(0, MAX_OVERVIEW_LINKS),
    linksTotal: links.length,
    others: { groups: left.length, memories: left.reduce((sum, r) => sum + r.count, 0) },
    // Periods only: memories whose timestamp is missing, unreadable or outside years 0000-9999
    undated: by === 'period' ? unopened.reduce((sum, r) => sum + r.count, 0) : 0
  }
}

// ---------- service ----------

function createMemoryGraphViews({ db = getNeo4jService(), recordStore = () => require('./federation/records/record-store').getRecordStore() } = {}) {
  const requireDb = async (what) => {
    if (!await db.isAvailable()) throw offline(what)
  }
  const inFlight = new Map()

  // Memories per day and category, over the whole graph: at most one row per day and category
  const dayCounts = async () => {
    const rows = await db.read(`
      MATCH (m:Memory)
      WITH m, ${utcInstant('m')} AS at
      WHERE at IS NOT NULL
      RETURN left(toString(at), 10) AS day, ${CATEGORY} AS category, count(*) AS count
    `)
    return rows.map((r) => ({ day: r.day, category: r.category, count: toNumber(r.count, 0) }))
  }

  const mergeEvents = async () => {
    const rows = await db.read(`
      MATCH (m:Memory) WHERE m.mergedAt IS NOT NULL
      RETURN m.id AS id, toString(m.mergedAt) AS at, size(coalesce(m.mergedFrom, [])) AS merged, m.category AS category,
             left(coalesce(m.content, ''), $previewLength) AS preview
      ORDER BY at DESC LIMIT $limit
    `, { previewLength: neo4j.int(EVENT_PREVIEW_LENGTH), limit: neo4j.int(MAX_MERGE_EVENTS) })
    return rows.filter((r) => Number.isFinite(Date.parse(r.at))).map((r) => ({
      at: new Date(r.at).toISOString(), kind: 'merge', memoryId: r.id, category: r.category, preview: r.preview, merged: toNumber(r.merged, 0)
    }))
  }

  const recordedMemories = async () => {
    const rows = await db.read(`
      MATCH (m:Memory) WHERE m.recordRoot IS NOT NULL
      RETURN m.id AS id, m.recordRoot AS root, m.recordHead AS head, m.category AS category, m.source AS source,
             left(coalesce(m.content, ''), $previewLength) AS preview
      ORDER BY m.id LIMIT $limit
    `, { previewLength: neo4j.int(EVENT_PREVIEW_LENGTH), limit: neo4j.int(MAX_RECORDED_MEMORIES) })
    return rows.map((r) => ({ ...r, imported: r.source === 'record' }))
  }

  // The fields a lineage reads of each held record that verifies, by CID: a CID's bytes never change, so a record is
  // read and verified once; one that cannot be read is tried again next time
  const lineageFields = new Map()
  const readRecords = async (store, entries, recorded) => {
    const roots = new Set(recorded.map((r) => r.root))
    for (const entry of entries) {
      if (lineageFields.has(entry.cid) || !roots.has(entry.kind === 'publish' ? entry.cid : entry.root)) continue
      const held = await store.get(entry.cid).catch(() => null)
      const verified = held ? verifyRecord(held.bytes, entry.cid) : null
      if (!verified?.ok) continue
      const { kind, root, target, author, createdAt, prev, note } = verified.record
      lineageFields.set(entry.cid, { kind, root, target, author, createdAt, prev, note })
    }
    return (cid) => lineageFields.get(cid) ?? null
  }

  const timeline = async (options = {}) => {
    await requireDb('the memory timeline')
    const [days, merges, recorded] = await Promise.all([dayCounts(), mergeEvents(), recordedMemories()])
    let events = merges
    if (recorded.length) {
      const store = recordStore()
      const entries = await store.list()
      events = [...recordEvents(entries, await readRecords(store, entries, recorded), recorded), ...merges]
    }
    return buildTimeline({ days, events, ...options })
  }

  // What the newest `limit` memories look like to clustering, without their embeddings: ids, model, the embedding's
  // size and first and last value (a new embedding changes them), category, tags and preview. Equal fingerprints
  // give equal clusters, so a cached answer is reused.
  const clusterFingerprint = async (limit, filter) => {
    const rows = await db.read(`
      MATCH (m:Memory)
      ${filter.where}
      WITH m ORDER BY m.timestamp DESC LIMIT $limit
      RETURN m.id AS id, m.embeddingModel AS model, size(coalesce(m.embedding, [])) AS size,
             m.embedding[0] AS first, m.embedding[-1] AS last, m.category AS category, m.tags AS tags,
             left(coalesce(m.content, ''), $previewLength) AS preview
    `, { ...filter.params, limit: neo4j.int(limit), previewLength: neo4j.int(PREVIEW_LENGTH) })
    const hash = crypto.createHash('sha256')
    for (const r of rows) hash.update(JSON.stringify([r.id, r.model, toNumber(r.size, 0), r.first, r.last, r.category, r.tags, r.preview]))
    return hash.digest('hex')
  }
  const clusterCache = new Map() // `${k}:${limit}:${scope}` -> { fingerprint, result }, the newest MAX_CACHED_CLUSTERINGS

  const clusters = async ({ k = null, limit = DEFAULT_CLUSTER_MEMORIES, scope = null } = {}) => {
    await requireDb('computing topic clusters')
    // One run per k, limit and scope at a time: a second caller waits for the first one's answer
    const key = `${k ?? 'auto'}:${limit}:${scopeKey(scope)}`
    if (inFlight.has(key)) return inFlight.get(key)
    const filter = scopeWhere(scope)
    const run = (async () => {
      const fingerprint = await clusterFingerprint(limit, filter)
      const cached = clusterCache.get(key)
      if (cached?.fingerprint === fingerprint) return cached.result
      const rows = await db.read(`
        MATCH (m:Memory)
        ${filter.where}
        WITH m ORDER BY m.timestamp DESC LIMIT $limit
        RETURN m.id AS id, m.category AS category, m.tags AS tags,
               left(coalesce(m.content, ''), $previewLength) AS preview, m.embedding AS embedding, m.embeddingModel AS model
      `, { ...filter.params, limit: neo4j.int(limit), previewLength: neo4j.int(PREVIEW_LENGTH) })
      const result = { limit, scope: scope ?? { category: null, from: null, to: null }, ...(await clusterRows(rows, { k })) }
      clusterCache.delete(key)
      clusterCache.set(key, { fingerprint, result })
      if (clusterCache.size > MAX_CACHED_CLUSTERINGS) clusterCache.delete(clusterCache.keys().next().value)
      return result
    })()
    inFlight.set(key, run)
    return run.finally(() => inFlight.delete(key))
  }

  // Every memory by category or period, and the RELATES_TO links between the groups: two aggregations over the
  // whole graph that return at most one row per group and MAX_LINK_ROWS group pairs. Dates are UTC (neo4j-time).
  const groupRowsFor = async (by) => {
    if (by === 'category') {
      return db.read(`
        MATCH (m:Memory)
        WITH m, ${utcInstant('m')} AS at
        RETURN ${CATEGORY} AS key, count(m) AS count, toString(min(at)) AS first, toString(max(at)) AS last
      `)
    }
    return db.read(`
      MATCH (m:Memory)
      WITH ${utcInstant('m')} AS at
      RETURN left(toString(at), 7) AS key, count(*) AS count, toString(min(at)) AS first, toString(max(at)) AS last
    `)
  }
  // Live links only: one the owner revoked is history, not a connection
  const linkRowsFor = (by, keyLength) => (by === 'category'
    ? db.read(`
        MATCH (a:Memory)-[r:RELATES_TO]->(b:Memory) WHERE r.revokedAt IS NULL
        WITH coalesce(a.category, $uncategorized) AS x, coalesce(b.category, $uncategorized) AS y, count(*) AS count
        RETURN x, y, count ORDER BY count DESC LIMIT $maxRows
      `, { uncategorized: UNCATEGORIZED, maxRows: neo4j.int(MAX_LINK_ROWS) })
    : db.read(`
        MATCH (a:Memory)-[r:RELATES_TO]->(b:Memory) WHERE r.revokedAt IS NULL
        WITH left(toString(${utcInstant('a')}), $keyLength) AS x, left(toString(${utcInstant('b')}), $keyLength) AS y
        WHERE x IS NOT NULL AND y IS NOT NULL
        WITH x, y, count(*) AS count
        RETURN x, y, count ORDER BY count DESC LIMIT $maxRows
      `, { keyLength: neo4j.int(keyLength), maxRows: neo4j.int(MAX_LINK_ROWS) }))

  // The links are the costly part: they are counted again only when a group's size or dates, the number of live or
  // revoked relationships, or the latest revocation changed since the last answer for the same grouping
  const overviewCache = new Map() // by -> { fingerprint, result }
  const overview = async ({ by = 'category' } = {}) => {
    await requireDb('the memory overview')
    const key = `overview:${by}`
    if (inFlight.has(key)) return inFlight.get(key)
    const run = (async () => {
      const [rows, [relationships]] = await Promise.all([
        groupRowsFor(by),
        db.read(`
          MATCH ()-[r:RELATES_TO]->()
          RETURN count(r) - count(r.revokedAt) AS count, count(r.revokedAt) AS revoked,
                 toString(max(r.revokedAt)) AS lastRevoked
        `)
      ])
      // Months while they fit, else years
      const months = rows.filter((r) => typeof r.key === 'string' && PERIOD_KEY.test(r.key)).length
      const unit = by === 'period' ? (months <= MAX_OVERVIEW_GROUPS ? 'month' : 'year') : null
      const groupRows = unit === 'year' ? foldYears(rows) : rows
      const fingerprint = crypto.createHash('sha256')
        .update(JSON.stringify([unit, toNumber(relationships?.count, 0), toNumber(relationships?.revoked, 0),
          relationships?.lastRevoked ?? null, groupRows.map((r) => [r.key, toNumber(r.count, 0), r.first, r.last])]))
        .digest('hex')
      const cached = overviewCache.get(by)
      if (cached?.fingerprint === fingerprint) return cached.result
      const linkRows = await linkRowsFor(by, unit === 'year' ? 4 : 7)
      const result = buildOverview({ by, unit, groupRows, linkRows })
      overviewCache.set(by, { fingerprint, result })
      return result
    })()
    inFlight.set(key, run)
    return run.finally(() => inFlight.delete(key))
  }

  const path = async ({ from, to, maxDepth = DEFAULT_PATH_DEPTH }) => {
    await requireDb('finding a path between memories')
    const depth = Math.max(1, Math.min(MAX_PATH_DEPTH, Math.floor(maxDepth)))
    const ends = await db.read(`
      MATCH (m:Memory) WHERE m.id IN [$from, $to]
      RETURN m.id AS id, m.embedding AS embedding
    `, { from, to })
    const embeddingOf = new Map(ends.map((r) => [r.id, r.embedding]))
    for (const id of [from, to]) if (!embeddingOf.has(id)) throw new HttpError(404, `Memory not found: ${id}`)

    // The depth is a checked integer: Cypher takes no parameter for a variable-length bound
    const [row] = await db.read(`
      MATCH (a:Memory {id: $from}), (b:Memory {id: $to})
      MATCH p = shortestPath((a)-[:RELATES_TO|MENTIONS*..${depth}]-(b))
      // Through memories and users only (an entity is not a step of this graph), never along a link the owner revoked
      WHERE all(n IN nodes(p) WHERE n:Memory OR n:User) AND all(r IN relationships(p) WHERE r.revokedAt IS NULL)
      RETURN [n IN nodes(p) | CASE
               WHEN n:Memory THEN {kind: 'memory', id: n.id, category: n.category, stage: n.stage, timestamp: n.timestamp,
                                   preview: left(coalesce(n.content, ''), $previewLength)}
               WHEN n:User THEN {kind: 'user', id: n.handle}
               ELSE {kind: 'other', id: null} END] AS nodes,
             [r IN relationships(p) | {type: toLower(type(r)),
                                       start: CASE WHEN startNode(r):Memory THEN startNode(r).id ELSE startNode(r).handle END}] AS steps
    `, { from, to, previewLength: neo4j.int(PREVIEW_LENGTH) })

    const similarity = cosine(embeddingOf.get(from), embeddingOf.get(to))
    if (!row) return { from, to, maxDepth: depth, found: false, nodes: [], steps: [], similarity }
    const nodes = row.nodes.map((n) => (n.kind === 'memory'
      ? { kind: 'memory', id: n.id, category: n.category, stage: toNumber(n.stage), timestamp: neo4jDateToISO(n.timestamp), preview: n.preview }
      : { kind: n.kind, id: n.id }))
    // Each step joins nodes[i] and nodes[i + 1]; `forward` says whether the relationship points that way
    const steps = row.steps.map((s, i) => ({ type: s.type, forward: s.start === nodes[i].id }))
    return { from, to, maxDepth: depth, found: true, length: steps.length, nodes, steps, similarity }
  }

  return { timeline, clusters, path, overview }
}

let shared = null
const getMemoryGraphViews = () => (shared ||= createMemoryGraphViews())

module.exports = {
  createMemoryGraphViews,
  getMemoryGraphViews,
  parseTimelineQuery,
  parseClusterQuery,
  parsePathQuery,
  parseOverviewQuery,
  buildTimeline,
  buildOverview,
  recordEvents,
  clusterRows,
  bucketStart,
  chooseUnit,
  MAX_BUCKETS,
  MAX_EVENTS,
  MAX_OVERVIEW_GROUPS
}
