// Plain logic behind the memory Visualization tab: indexing the graph for the instanced 3D view, grouping for the
// layout, which nodes a filter shows, node colors, path highlights, node lookup for the path pickers and the
// timeline chart geometry. No React, no DOM: tests/unit/client-memory-graph.test.js runs it under Node.

// Edge kinds as the 3D view codes them (edgeTypes): plain relations, user mentions, entity mentions, supersession
// (newer -> older), contradictions and typed relations (supports, elaborates)
export const EDGE = { relates: 0, mentions: 1, entity: 2, supersedes: 3, contradicts: 4, typed: 5 };

const edgeCode = (edge, target) => {
  if (edge.type === 'mentions') return target?.type === 'entity' ? EDGE.entity : EDGE.mentions;
  if (edge.type === 'supersedes') return EDGE.supersedes;
  if (edge.type === 'contradicts') return EDGE.contradicts;
  return edge.kind ? EDGE.typed : EDGE.relates;
};

/**
 * Index the graph API answer: nodes in the server's order, a Map from id to index, memory, user and entity index
 * lists, edges as a Uint32Array of index pairs (an edge to an unknown node is dropped) with their kinds (EDGE) and
 * whether the owner revoked them, each node's neighbours over live edges, and the live pairs the layout pulls on.
 */
export const indexGraph = ({ nodes = [], edges = [] } = {}) => {
  const indexById = new Map(nodes.map((n, i) => [n.id, i]));
  const memoryIdx = [];
  const userIdx = [];
  const entityIdx = [];
  nodes.forEach((n, i) =>
    (n.type === 'user' ? userIdx : n.type === 'entity' ? entityIdx : memoryIdx).push(i)
  );
  const pairs = [];
  const types = [];
  const revoked = [];
  const live = [];
  const neighbors = nodes.map(() => []);
  for (const edge of edges) {
    const a = indexById.get(edge.source);
    const b = indexById.get(edge.target);
    if (a === undefined || b === undefined || a === b) continue;
    pairs.push(a, b);
    types.push(edgeCode(edge, nodes[b]));
    revoked.push(edge.revoked ? 1 : 0);
    if (edge.revoked) continue;
    live.push(a, b);
    neighbors[a].push(b);
    neighbors[b].push(a);
  }
  return {
    nodes,
    indexById,
    memoryIdx,
    userIdx,
    entityIdx,
    edgePairs: Uint32Array.from(pairs),
    edgeTypes: Uint8Array.from(types),
    edgeRevoked: Uint8Array.from(revoked),
    layoutPairs: Uint32Array.from(live),
    neighbors,
  };
};

/** Which edges show (1): revoked ones only with `showRevoked` (both ends must show as well; the 3D view checks) */
export const edgeMask = (graph, { showRevoked = false } = {}) =>
  Uint8Array.from(graph.edgeRevoked, r => (r && !showRevoked ? 0 : 1));

/** Theme color key of an edge kind */
export const edgeColorKey = code =>
  ({
    [EDGE.mentions]: 'primary',
    [EDGE.entity]: 'secondary',
    [EDGE.supersedes]: 'warning',
    [EDGE.contradicts]: 'error',
    [EDGE.typed]: 'info',
  })[code] || 'textTertiary';

/**
 * How far an edge's end fades toward the background: a supersession fades toward the older memory (its target), so
 * the line reads newer -> older; a revoked edge (shown only on request) fades along its length
 */
export const edgeFade = (code, isRevoked) => {
  const base = isRevoked ? 0.6 : 0;
  return { start: base, end: code === EDGE.supersedes ? Math.max(base, 0.7) : base };
};

/** How far a node fades toward the background: a superseded memory is dimmed, it is kept but no longer current */
export const nodeFade = node => (node.type === 'memory' && node.superseded ? 0.55 : 0);

/**
 * Layout groups: 'category' gives each memory category a group, 'topic' each topic cluster (from the clusters
 * API's assignments); users and memories outside every cluster get -1. Returns { groups: Int32Array, labels } or
 * null for a free layout.
 */
export const layoutGroups = (nodes, mode, clusters) => {
  if (mode === 'category') {
    const labels = [
      ...new Set(nodes.filter(n => n.type === 'memory').map(n => n.category || 'uncategorized')),
    ].sort();
    const index = new Map(labels.map((l, i) => [l, i]));
    const groups = Int32Array.from(nodes, n =>
      n.type === 'memory' ? index.get(n.category || 'uncategorized') : -1
    );
    return { groups, labels };
  }
  if (mode === 'topic' && clusters?.clusters?.length) {
    const groups = Int32Array.from(nodes, n => clusters.assignments?.[n.id] ?? -1);
    return { groups, labels: clusters.clusters.map(c => c.label) };
  }
  return null;
};

/**
 * Which nodes show (1) or hide (0): categories switched off, users or entities hidden, the search text, the time
 * cutoff (memories created after it are hidden; users and entities stay while one of their memories shows) and one
 * entity's neighbourhood (`entityFocus`, a node index: only the memories that name it, and the entity). Search
 * matches the text preview, tags, category, a username or an entity name.
 */
export const visibilityMask = (
  graph,
  {
    categories = {},
    showUsers = true,
    showEntities = true,
    search = '',
    until = null,
    entityFocus = null,
  }
) => {
  const { nodes, neighbors } = graph;
  const mask = new Uint8Array(nodes.length);
  const term = search.trim().toLowerCase();
  const cutoff = until === null ? null : Number(until);
  const naming = entityFocus === null ? null : new Set(neighbors[entityFocus] || []);
  nodes.forEach((node, i) => {
    if (node.type !== 'memory') return;
    if (naming && !naming.has(i)) return;
    if (categories[node.category] === false) return;
    if (cutoff !== null && Date.parse(node.timestamp) > cutoff) return;
    if (
      term &&
      !node.contentPreview?.toLowerCase().includes(term) &&
      !node.tags?.some(tag => String(tag).toLowerCase().includes(term)) &&
      !node.category?.toLowerCase().includes(term)
    ) {
      return;
    }
    mask[i] = 1;
  });
  if (showUsers) {
    nodes.forEach((node, i) => {
      if (node.type !== 'user') return;
      const named = term && node.username?.toLowerCase().includes(term);
      const linked = neighbors[i].some(j => mask[j] === 1);
      if (named || linked) mask[i] = 1;
    });
  }
  nodes.forEach((node, i) => {
    if (node.type !== 'entity') return;
    if (i === entityFocus) {
      mask[i] = 1;
      return;
    }
    if (!showEntities || naming) return;
    const named = term && node.name?.toLowerCase().includes(term);
    const linked = neighbors[i].some(j => mask[j] === 1 && nodes[j].type === 'memory');
    if (named || linked) mask[i] = 1;
  });
  return mask;
};

/** Oldest and newest memory timestamps (ms), or null when there is no dated memory */
export const timeRange = nodes => {
  let min = Infinity;
  let max = -Infinity;
  for (const node of nodes) {
    if (node.type !== 'memory') continue;
    const t = Date.parse(node.timestamp);
    if (!Number.isFinite(t)) continue;
    if (t < min) min = t;
    if (t > max) max = t;
  }
  return Number.isFinite(min) ? { min, max } : null;
};

// The palette topic clusters cycle through: the theme's category colors, so every theme styles them
const TOPIC_PALETTE_KEYS = [
  'categoryEmergence',
  'categoryLiminal',
  'categoryQuantum',
  'categoryGlitch',
  'categoryVoid',
  'categoryEconomic',
  'categorySocial',
  'categoryLinguistic',
  'categoryTechnical',
  'categoryPhilosophy',
  'categoryCreativity',
  'categoryDiscovery',
];

/** Theme color key of topic cluster `id` (null for none) */
export const topicColorKey = id =>
  id === null || id === undefined || id < 0
    ? 'categoryOther'
    : TOPIC_PALETTE_KEYS[id % TOPIC_PALETTE_KEYS.length];

/**
 * The color of every node as a theme color string, by mode: the memory's category (categoryKeyOf maps a category
 * to its theme key), its topic cluster, or its age (a mix from the oldest, textTertiary, to the newest, primary,
 * as a `{ from, to, t }` for the caller to blend). Users are textPrimary and entities secondary in every mode.
 */
export const nodeColorSpec = (node, mode, { categoryKeyOf, assignments, range }) => {
  if (node.type === 'user') return { key: 'textPrimary' };
  if (node.type === 'entity') return { key: 'secondary' };
  if (mode === 'topic') return { key: topicColorKey(assignments?.[node.id]) };
  if (mode === 'age' && range) {
    const span = range.max - range.min;
    const t = span > 0 ? (Date.parse(node.timestamp) - range.min) / span : 1;
    return {
      from: 'textTertiary',
      to: 'primary',
      t: Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0,
    };
  }
  return { key: categoryKeyOf(node.category) };
};

/** Node size: memories grow with importance (0.7 to 1.5), users are a fixed 1.4, entities 1.3 */
export const nodeScale = node => {
  if (node.type === 'user') return 1.4;
  if (node.type === 'entity') return 1.3;
  return 0.7 + Math.min(1, Math.max(0, Number(node.importance) || 0.5)) * 0.8;
};

/**
 * The part of a path the 3D view can draw: indexes of path nodes that are in the loaded graph and the index pairs
 * of consecutive path nodes that both are. `missing` counts path nodes outside the loaded graph.
 */
export const pathInGraph = (path, indexById) => {
  if (!path?.found) return { nodes: new Set(), segments: [], missing: 0 };
  const indexes = path.nodes.map(n => indexById.get(n.id));
  const segments = [];
  for (let i = 0; i + 1 < indexes.length; i++) {
    if (indexes[i] !== undefined && indexes[i + 1] !== undefined)
      segments.push([indexes[i], indexes[i + 1]]);
  }
  return {
    nodes: new Set(indexes.filter(i => i !== undefined)),
    segments,
    missing: indexes.filter(i => i === undefined).length,
  };
};

/** Memories whose preview, tags or id match `query`, best first (text starting with it, then containing it) */
export const matchMemories = (nodes, query, limit = 8) => {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  const scored = [];
  for (const node of nodes) {
    if (node.type !== 'memory') continue;
    const text = node.contentPreview?.toLowerCase() || '';
    let score = 0;
    if (node.id.toLowerCase() === term) score = 4;
    else if (text.startsWith(term)) score = 3;
    else if (text.includes(term)) score = 2;
    else if (node.tags?.some(tag => String(tag).toLowerCase().includes(term))) score = 1;
    if (score) scored.push({ node, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || (a.node.timestamp < b.node.timestamp ? 1 : -1))
    .slice(0, limit)
    .map(s => s.node);
};

// ---------- timeline ----------

export const EVENT_KINDS = ['publish', 'patch', 'withdraw', 'note', 'merge'];

/**
 * Bar geometry for the stacked timeline: one column per bucket across `width`, each stacked by category in
 * `order`, scaled to the largest bucket over `height`. Returns { columnWidth, max, columns: [{ x, segments:
 * [{ category, y, height }] }] }.
 */
export const timelineColumns = (buckets, { width, height, order }) => {
  const max = Math.max(1, ...buckets.map(b => b.total));
  const columnWidth = buckets.length ? width / buckets.length : width;
  const columns = buckets.map((bucket, i) => {
    let y = height;
    const segments = [];
    for (const category of order) {
      const count = bucket.categories?.[category] || 0;
      if (!count) continue;
      const h = (count / max) * height;
      y -= h;
      segments.push({ category, y, height: h });
    }
    return { x: i * columnWidth, segments };
  });
  return { columnWidth, max, columns };
};

/** Category order for stacking: most memories overall first */
export const timelineCategories = buckets => {
  const totals = {};
  for (const b of buckets)
    for (const [c, n] of Object.entries(b.categories || {})) totals[c] = (totals[c] || 0) + n;
  return Object.entries(totals)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([c]) => c);
};

/** Running total of memories at the end of each bucket, starting from `before` */
export const runningTotals = (buckets, before = 0) => {
  let sum = before;
  return buckets.map(b => (sum += b.total));
};

/** The bucket under x (0..width), clamped to the ends */
export const bucketAtX = (x, width, count) =>
  count ? Math.min(count - 1, Math.max(0, Math.floor((x / width) * count))) : -1;

/** Events of the loaded list that fall in a bucket ([start, end) as YYYY-MM-DD) */
export const eventsInBucket = (events, bucket) =>
  bucket
    ? events.filter(e => e.at.slice(0, 10) >= bucket.start && e.at.slice(0, 10) < bucket.end)
    : [];
