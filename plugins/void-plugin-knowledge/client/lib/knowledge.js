// Plain helpers for the Knowledge page (no React), so unit tests can import them under Node.

export const dayOf = iso => (typeof iso === 'string' ? iso.slice(0, 10) : '');

export const hostOf = url => (URL.canParse(url) ? new URL(url).hostname : '');

// What the owner typed is a URL (otherwise it is a Wikipedia title and the language field applies)
export const isUrlInput = text => /^[a-z][a-z0-9+.-]*:\/\//i.test(String(text || '').trim());

export const kindLabel = source =>
  source.kind === 'wikipedia' ? `Wikipedia ${source.lang}` : hostOf(source.url) || 'Page';

// The revision as the owner reads it: Wikipedia's revision id, else when the page was retrieved
// "Revision 123 · retrieved <day>" (Wikipedia), "Last modified <day> · retrieved <day>" or "Retrieved <day>" (a page)
export const revisionLabel = (source, revision) => {
  const retrieved = dayOf(revision?.retrievedAt);
  if (source.kind === 'wikipedia' && revision?.revisionId) {
    return `Revision ${revision.revisionId} · retrieved ${retrieved}`;
  }
  if (revision?.revisionTimestamp) {
    return `Last modified ${dayOf(revision.revisionTimestamp)} · retrieved ${retrieved}`;
  }
  return `Retrieved ${retrieved}`;
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// "1 new · 2 changed · 5 kept · 1 retired" for a refresh; null for a source's first revision
export const changeSummary = (revision, n) => {
  if (!revision?.changes || n <= 1) return null;
  const { added = 0, replaced = 0, kept = 0, retired = 0 } = revision.changes;
  return [
    added && `${added} new`,
    replaced && `${replaced} changed`,
    kept && `${kept} kept`,
    retired && `${retired} retired`,
  ]
    .filter(Boolean)
    .join(' · ');
};

export const passagesLabel = revision => plural(revision?.passages ?? 0, 'passage', 'passages');

// Why the search tester says chat would not get a passage
const REASONS = {
  'weak-match': 'weak match, chat leaves it out',
  'earlier-revision': 'from an earlier revision',
  archived: 'source archived',
  'injection-signals': 'flagged: looks like instructions to a model',
  'not-in-ledger': 'not from a source listed here',
  'over-budget': 'matches, but does not fit what chat is sent',
  'short-message': 'message too short: chat is sent nothing',
};
export const reasonLabel = reason => REASONS[reason] || reason || '';
