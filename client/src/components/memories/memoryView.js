// Pure helpers for showing memory recall (chat DebugPanel) and memory hygiene (Memories page).
// Theme classes only: see docs/THEME.md.

const fixed = (n, digits = 2) =>
  typeof n === 'number' && Number.isFinite(n) ? n.toFixed(digits) : '?';

// One badge per list a memory matched in: "vector #2 (0.83)", "text #1 (4.20)".
export const provenanceBadges = provenance => {
  if (!provenance) return [];
  const badges = [];
  if (provenance.vectorRank != null) {
    badges.push({
      key: 'vector',
      label: `vector #${provenance.vectorRank} (${fixed(provenance.vectorScore)})`,
      className: 'bg-highlight/15 text-highlight border-highlight/30',
    });
  }
  if (provenance.textRank != null) {
    badges.push({
      key: 'text',
      label: `text #${provenance.textRank} (${fixed(provenance.textScore)})`,
      className: 'bg-info/15 text-info border-info/30',
    });
  }
  return badges;
};

const MATCH_SOURCE_TEXT = {
  user: 'about this user',
  category: 'same category',
  recent: 'recent, important',
};

export const matchSummary = memory => {
  if (memory?.matchSource === 'hybrid') {
    const sources = memory.provenance?.sources || [];
    return sources.map(s => (s === 'fulltext' ? 'text' : s)).join(' + ') || 'search';
  }
  return MATCH_SOURCE_TEXT[memory?.matchSource] || 'unknown';
};

const MODE_TEXT = {
  hybrid: 'Hybrid (vector + text)',
  'hybrid-in-process-vector': 'Hybrid (in-process vector + text)',
  'vector-only': 'Vector only',
  'in-process-vector-only': 'In-process vector only',
  'fulltext-only': 'Text only',
  none: 'No search',
};

const NOTE_TEXT = {
  'embedding-unavailable': 'Embedding model unreachable or too slow: vector search skipped',
  'vector-dimension-mismatch':
    'Query embedding dimension differs from the vector index: vector search skipped while the index is rebuilt',
  'vector-index-pending': 'Vector index not built yet: vector search skipped',
  'vector-index-unsupported':
    'This Neo4j has no vector index support: similarity computed in-process (slow on large graphs)',
  'fulltext-index-unavailable': 'Full-text index unavailable: text matching skipped',
  'reembed-needed':
    'Some memories were embedded with a different model and are left out of vector search until you re-embed them',
};

// How the search ran; degraded when anything fell back.
export const searchModeView = search => {
  if (!search) return null;
  const notes = (search.notes || []).map(n => NOTE_TEXT[n] || n);
  const degraded = notes.length > 0 || search.mode !== 'hybrid';
  const k = search.k != null ? `, RRF k=${search.k}` : '';
  return {
    label: `${MODE_TEXT[search.mode] || search.mode}${k}`,
    notes,
    degraded,
    className: degraded ? 'text-warning' : 'text-success',
  };
};

const REASON_TEXT = { text: 'same text', vector: 'similar meaning' };

export const reasonLabel = (reasons = []) => reasons.map(r => REASON_TEXT[r] || r).join(' + ');

export const formatSimilarity = value => {
  const pct = Math.round(value * 1000) / 10;
  return `${pct}%`;
};

export const previewText = (content, max = 160) => {
  const text = typeof content === 'string' ? content : content?.text || '';
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

// Re-embed job state (GET /api/memories/hygiene/reembed and `memory:reembed` events): one line for
// the Hygiene tab. Empty before the first run.
export const reembedSummary = job => {
  if (!job || job.status === 'idle') return '';
  const counts = `${job.updated} re-embedded${job.skipped ? `, ${job.skipped} skipped` : ''}${
    job.failed ? `, ${job.failed} the model could not embed` : ''
  }`;
  switch (job.status) {
    case 'running':
      return job.total == null
        ? 'Counting the memories to re-embed…'
        : `${job.processed} of ${job.total} memories · ${counts}`;
    case 'done':
      return `Finished: ${counts}`;
    case 'cancelled':
      return `Cancelled after ${counts}. Start again to re-embed the rest.`;
    default:
      return `Failed after ${counts}: ${job.error}`;
  }
};

// Why memories need re-embedding (the index status' reembedNeeded.byModel), one phrase per group: no embedding,
// another model's (recorded false: assumed, embedded before models were recorded), or another size.
export const reembedReasons = needed =>
  (needed?.byModel || []).map(({ model, dimension, recorded, count }) => {
    if (dimension == null) return `${count} with no embedding`;
    const assumed = recorded === false ? ', from before models were recorded' : '';
    if (model && model !== needed.model)
      return `${count} embedded by ${model} (${dimension}-dim${assumed})`;
    if (model) return `${count} at ${dimension} dimensions`;
    return `${count} at ${dimension} dimensions (model not recorded)`;
  });
