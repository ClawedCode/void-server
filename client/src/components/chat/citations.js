// Pure helpers for what an assistant message drew on: the memories (message.citations, written by the server's
// memory-citations.js) and the plugin context blocks (message.pluginContext, plugin-context.js).
// Each citation: { ref, memoryId, cited, spans, preview, category, source, scope, untrusted, relevanceScore,
// matchSource }; spans are [start, end) offsets into the stored message content.
// Each plugin context entry: { plugin, provider, status, tokens, requestedTokens, maxTokens, truncated, durationMs,
// signals, error, text, ref, label, cited, spans }; replies written before plugin citations have no text or ref.
import { shortName } from '../plugins/connectionsView.js';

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
      refs: [...refs].sort(refOrder),
    });
    cursor = at + bracket.length;
  }
  if (cursor < text.length || !segments.length) segments.push({ text: text.slice(cursor) });
  return segments;
};

const refNumber = ref => Number(String(ref).replace(/\D/g, '')) || 0;
// Memories (M) before plugin blocks (P), each in label order
const refOrder = (x, y) =>
  String(x.ref)[0] === String(y.ref)[0]
    ? refNumber(x.ref) - refNumber(y.ref)
    : String(x.ref)[0] === 'M'
      ? -1
      : 1;

const NOT_SENT = {
  empty: 'sent nothing',
  timeout: 'too slow, left out',
  error: 'failed, left out',
  'over-budget': 'no room left in the budget',
};

/**
 * The plugin context line under a reply and its entries, or null when no plugin ran for it. Sent blocks come
 * first (cited ones first, in label order), then the providers whose block was left out, with why.
 */
export const pluginContextView = entries => {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const sent = entries.filter(e => e.status === 'sent');
  const left = entries.filter(e => e.status !== 'sent');
  const cited = sent.filter(e => e.cited);
  const parts = [];
  if (sent.length)
    parts.push(`${sent.length} plugin ${sent.length === 1 ? 'block' : 'blocks'} in context`);
  if (cited.length) parts.push(`${cited.length} cited`);
  if (left.length) parts.push(`${left.length} left out`);
  if (!sent.length) parts.unshift('Plugin context');
  // Label order where every block has one (replies before plugin citations have none)
  const byRef = list => (list.every(e => e.ref) ? [...list].sort(refOrder) : list);
  const ordered = [...byRef(cited), ...byRef(sent.filter(e => !e.cited))];
  return {
    label: parts.join(' · '),
    items: [...ordered, ...left].map(e => ({
      ...e,
      key: `${e.plugin}/${e.provider}`,
      name: shortName(e.plugin),
      statusText:
        e.status === 'sent'
          ? [
              e.cited
                ? `cited ${e.spans?.length > 1 ? `${e.spans.length}×` : ''}`.trim()
                : 'in context',
              e.truncated ? 'cut to fit' : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : NOT_SENT[e.status] || e.status,
      flagged: Array.isArray(e.signals) && e.signals.length > 0,
    })),
  };
};

/**
 * Memory citations and labelled plugin blocks as one list for citationSegments; a plugin block is marked
 * `kind: 'plugin'` and `untrusted`, with `preview` the exact text the reply saw.
 */
export const citedRefs = (citations, pluginContext) => [
  ...(Array.isArray(citations) ? citations : []),
  ...(Array.isArray(pluginContext) ? pluginContext : [])
    .filter(e => e.ref && e.label)
    .map(e => ({
      ref: e.ref,
      cited: e.cited,
      spans: e.spans,
      kind: 'plugin',
      plugin: shortName(e.plugin),
      provider: e.provider,
      preview: e.text || '',
      untrusted: true,
    })),
];
