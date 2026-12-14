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

/**
 * The reply text as segments for inline highlights: [{ text }] for plain text and [{ text, refs }] for a bracket
 * that cites memories, refs being the citations it names ({ ref, preview, untrusted, ... }).
 *
 * Spans are offsets into the stored `content`; what is shown (`displayContent`, parseMessageContent) can differ
 * from it (reasoning and memory tags taken out, a wrapper removed), so each bracket is found again in the shown
 * text, in order, by its exact text. A bracket the shown text no longer has is skipped.
 */
export const citationSegments = (displayContent, content, citations) => {
  const text = typeof displayContent === 'string' ? displayContent : '';
  if (!Array.isArray(citations) || !citations.length || typeof content !== 'string')
    return [{ text }];

  // One entry per distinct span, with every citation naming it
  const bySpan = new Map();
  for (const c of citations) {
    if (!c?.cited || !Array.isArray(c.spans)) continue;
    for (const span of c.spans) {
      if (!Array.isArray(span) || span.length !== 2) continue;
      const [start, end] = span;
      if (!(start >= 0 && end > start && end <= content.length)) continue;
      const key = `${start}:${end}`;
      if (!bySpan.has(key)) bySpan.set(key, { start, end, refs: [] });
      bySpan.get(key).refs.push(c);
    }
  }
  const spans = [...bySpan.values()].sort((x, y) => x.start - y.start);

  const segments = [];
  let cursor = 0;
  for (const { start, end, refs } of spans) {
    const bracket = content.slice(start, end);
    const at = text.indexOf(bracket, cursor);
    if (at === -1) continue;
    if (at > cursor) segments.push({ text: text.slice(cursor, at) });
    segments.push({
      text: bracket,
      refs: [...refs].sort((x, y) => refNumber(x.ref) - refNumber(y.ref)),
    });
    cursor = at + bracket.length;
  }
  if (cursor < text.length || !segments.length) segments.push({ text: text.slice(cursor) });
  return segments;
};

const refNumber = ref => Number(String(ref).replace(/\D/g, '')) || 0;
