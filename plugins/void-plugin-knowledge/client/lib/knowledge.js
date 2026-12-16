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

// Scheduled refresh: the choices on a source card ('off' stands for no schedule)
const EVERY_LABELS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
export const refreshOptions = (intervals = []) => [
  { value: 'off', label: 'Only when I refresh' },
  ...intervals.map(every => ({
    value: every,
    label: EVERY_LABELS[every] || every,
  })),
];

// "Checks weekly, next on <day>", or why it will not run; null when the source is not scheduled. job is the
// scheduler job's state from /status (refreshJob), which the owner can pause under Settings › Jobs.
export const refreshLabel = (source, job) => {
  const refresh = source?.refresh;
  if (!refresh) return null;
  const every = `Checks ${refresh.every}`;
  if (source.archived) return `${every}; paused while archived`;
  if (job && !job.enabled) return `${every}; paused under Settings › Jobs`;
  if (refresh.failures) return `${every}, next try on ${dayOf(refresh.nextAt)}`;
  return `${every}, next on ${dayOf(refresh.nextAt)}`;
};

// "Last scheduled check failed (2 in a row) on <day>: <message>"; null when the last one did not fail
export const refreshError = source => {
  const refresh = source?.refresh;
  if (!refresh?.failures || !refresh.lastError) return null;
  const times = refresh.failures > 1 ? ` (${refresh.failures} in a row)` : '';
  return `Last scheduled check failed${times} on ${dayOf(refresh.lastError.at)}: ${refresh.lastError.message}`;
};
