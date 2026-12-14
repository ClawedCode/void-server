// Pure helpers for the memories an assistant message drew on (message.citations, written by the server's
// memory-citations.js). Each citation: { ref, memoryId, cited, spans, preview, category, source, scope,
// untrusted, relevanceScore, matchSource }; spans are [start, end) offsets into the stored message content.

// The summary line and the entries, cited first (in label order), then the ones only in context.
export const citationView = citations => {
  if (!Array.isArray(citations) || citations.length === 0) return null;
  const cited = citations.filter(c => c.cited);
  const uncited = citations.filter(c => !c.cited);
  const n = citations.length;
  const label = `${n} ${n === 1 ? 'memory' : 'memories'} in context${cited.length ? ` · ${cited.length} cited` : ''}`;
  return {
    label,
    items: [...cited, ...uncited].map(c => ({
      ...c,
      status: c.cited
        ? `cited ${c.spans?.length > 1 ? `${c.spans.length}×` : ''}`.trim()
        : 'in context',
    })),
  };
};
