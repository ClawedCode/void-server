// Pure helpers for the memory graph views (Timeline tab, graph review, memory links): labels and summaries,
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
    match: 'name match',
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
  return item.suggestion === 'supersedes'
    ? 'A newer memory may replace an older one'
    : 'Two memories may contradict each other';
};

export const reviewOriginLabel = origin =>
  ({ chat: 'from chat', analyze: 'analysis you asked for', scan: 'contradiction scan' })[origin] ||
  origin;

// The two memories of a contradiction, newer first
export const contradictionPair = item =>
  item.newer === item.b ? { newer: item.b, older: item.a } : { newer: item.a, older: item.b };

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
