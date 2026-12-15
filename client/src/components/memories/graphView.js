// Pure helpers for the memory graph views (History tab, graph review, memory links): labels and summaries,
// no React, so tests/unit/client-memory-graph.test.js can import them under Node.

export const ENTITY_KINDS = ['person', 'project', 'place', 'organization', 'concept', 'thing'];

// The day part of an ISO timestamp, or 'unknown date'
export const dayOf = timestamp =>
  typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}/.test(timestamp)
    ? timestamp.slice(0, 10)
    : 'unknown date';

const RELATION_LABELS = {
  supports: ['Supports', 'Supported by'],
  elaborates: ['Elaborates on', 'Elaborated by'],
};

// How a link reads from the memory being viewed: "Supersedes", "Superseded by", "Contradicts", ...
export const linkLabel = link => {
  const out = link.direction === 'out';
  if (link.type === 'SUPERSEDES') return out ? 'Supersedes' : 'Superseded by';
  if (link.type === 'CONTRADICTS') return 'Contradicts';
  const pair = RELATION_LABELS[link.kind];
  if (pair) return out ? pair[0] : pair[1];
  return 'Related to';
};

// Who made a link
export const linkMaker = by =>
  ({
    owner: 'by you',
    model: 'proposed by the local model, approved by you',
    peer: 'from a federation peer, approved by you',
    match: 'name match',
    plugin: 'by a plugin, on your request',
  })[by] || 'earlier link';

// A memory's links split into what the owner reads first: current ones, then revoked history
export const splitLinks = (links = []) => ({
  active: links.filter(l => !l.revokedAt),
  revoked: links.filter(l => l.revokedAt),
});

// One line saying what a review item proposes
export const reviewTitle = item => {
  if (item.kind === 'entity') return `New ${item.entity.kind}: ${item.entity.name}`;
  if (item.kind === 'relation')
    return item.relation === 'supports'
      ? 'One memory supports another'
      : 'One memory elaborates on another';
  if (item.kind === 'peer-revoked') return 'The sender revoked this';
  if (item.origin === 'peer') return 'A peer replaced one of its memories with a newer one';
  return item.suggestion === 'supersedes'
    ? 'A newer memory may replace an older one'
    : 'Two memories may contradict each other';
};

export const reviewOriginLabel = origin =>
  ({
    chat: 'from chat',
    analyze: 'analysis you asked for',
    scan: 'contradiction scan',
    peer: 'from a federation peer',
  })[origin] || origin;

// Memories written by someone else: a federation peer, the marketplace, a published record, a web page a plugin
// fetched or an event from someone else's calendar file (server: memory-record-state.js UNTRUSTED_SOURCES)
const IMPORTED_SOURCES = {
  federation: 'from a peer',
  marketplace: 'from IPFS',
  record: 'from a record',
  web: 'from the web',
  'calendar-import': 'from a calendar file',
};
export const isImported = memory => Boolean(memory && IMPORTED_SOURCES[memory.source]);
export const importedLabel = memory => IMPORTED_SOURCES[memory?.source] || null;

// When this server learned a memory: the owner's own by its timestamp, an imported one by when it was received here
// (its own timestamp is what the sender wrote). An import with no received date is never the newer one.
export const learnedAt = memory => {
  const value = isImported(memory) ? memory.receivedAt : memory?.timestamp;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
};

/**
 * The two memories of a contradiction, newer first, by when this server learned them (with both memories at hand),
 * else as proposed. A peer's supersession of its own memories keeps the peer's order: it knows which it wrote later,
 * and both arrived here at about the same time. `peerOverOwn` is true when the newer one is imported and the older
 * is the owner's own: replacing the owner's memory with someone else's is then never the suggested action.
 */
export const contradictionPair = (item, memories = {}) => {
  const a = memories[item.a];
  const b = memories[item.b];
  const bNewer =
    a && b && item.origin !== 'peer' ? learnedAt(b) > learnedAt(a) : item.newer === item.b;
  const [newer, older] = bNewer ? [item.b, item.a] : [item.a, item.b];
  return {
    newer,
    older,
    peerOverOwn:
      isImported(memories[newer]) && Boolean(memories[older]) && !isImported(memories[older]),
  };
};

// Scan progress in percent, or null while the total is not known
export const scanPercent = scan =>
  scan?.total ? Math.min(100, Math.round((100 * (scan.processed || 0)) / scan.total)) : null;

// What a topic timeline answers, in a sentence
export const timelineSummary = timeline => {
  if (!timeline?.count) return 'Nothing in memory matches that yet.';
  const first = dayOf(timeline.first?.timestamp);
  const latest = dayOf(timeline.latest?.timestamp);
  const memories = timeline.count === 1 ? '1 memory' : `${timeline.count} memories`;
  if (first === latest) return `First recorded on ${first} (${memories}).`;
  return `First recorded on ${first}, most recently on ${latest} (${memories}).`;
};

// Aliases typed as one comma-separated line -> a clean list
export const parseAliases = text => [
  ...new Set(
    String(text || '')
      .split(',')
      .map(a => a.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  ),
];
