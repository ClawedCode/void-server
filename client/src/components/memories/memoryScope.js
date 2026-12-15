// Pure helpers for memory scopes (Memories page filter, Inbox tab, chat space control).
// The rule matches server/services/memory-scope.js. Theme classes only: see docs/THEME.md.

export const SHARED = 'shared';
const ID = '[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}';
const SPACE_ID = new RegExp(`^${ID}$`);
const NAMED_SCOPE = new RegExp(`^(space|person|plugin):${ID}$`);
// A subscribed canon's records: the canon's genesis CID (docs/FEDERATION.md, Canons)
const CANON_SCOPE = /^canon:bafkrei[a-z2-7]{52}$/;

export const isScope = value =>
  value === SHARED ||
  (typeof value === 'string' && (NAMED_SCOPE.test(value) || CANON_SCOPE.test(value)));
export const isSpaceId = value => typeof value === 'string' && SPACE_ID.test(value);

export const scopeOf = memory => memory?.scope || SHARED;

const SCOPE_KIND_LABEL = { space: 'Space', person: 'Person', plugin: 'Plugin' };

export const scopeLabel = scope => {
  if (!scope || scope === SHARED) return 'Shared';
  const [kind, id] = scope.split(/:(.*)/);
  if (kind === 'canon') return `Canon: ${id.slice(0, 12)}…${id.slice(-6)}`;
  return `${SCOPE_KIND_LABEL[kind] || kind}: ${id}`;
};

export const scopeBadgeClass = scope => {
  if (!scope || scope === SHARED) return 'bg-surface text-text-secondary border-border';
  if (scope.startsWith('canon:')) return 'bg-success/10 text-success border-success/30';
  return scope.startsWith('person:')
    ? 'bg-info/15 text-info border-info/30'
    : 'bg-highlight/15 text-highlight border-highlight/30';
};

// '' means every scope
export const filterByScope = (memories, scope) =>
  scope ? memories.filter(m => scopeOf(m) === scope) : memories;

// A search may name at most this many scopes (server: MAX_ACTIVE_SCOPES)
const MAX_SEARCH_SCOPES = 16;

// The scopes param for /api/memories/search: the selected scope, or the named scopes in use when
// the filter shows all. Shared memories are always searched.
export const searchScopesParam = (selected, scopesInUse) => {
  if (selected) return selected === SHARED ? '' : selected;
  return scopesInUse
    .map(s => s.scope)
    .filter(s => s !== SHARED)
    .slice(0, MAX_SEARCH_SCOPES)
    .join(',');
};

const KIND_LABEL = {
  model: 'Model proposal',
  federation: 'Federation import',
  marketplace: 'IPFS import',
  record: 'Published record',
};
export const inboxKindLabel = kind => KIND_LABEL[kind] || kind;
