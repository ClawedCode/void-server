// Recently used command palette entries: a short list of entry ids (never labels or paths) in
// localStorage, newest first.
export const RECENTS_KEY = 'void-command-palette-recent';
export const MAX_RECENTS = 8;
const MAX_ID_LENGTH = 200;

const isId = id => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH;

export const readRecents = storage => {
  if (!storage) return [];
  // Storage can throw (disabled, private mode) and the value may be anything another version wrote
  let parsed;
  try {
    parsed = JSON.parse(storage.getItem(RECENTS_KEY) ?? '[]');
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? [...new Set(parsed.filter(isId))].slice(0, MAX_RECENTS) : [];
};

// Moves (or adds) id to the front and saves; returns the new list even when it could not be saved.
export const pushRecent = (storage, id) => {
  const next = [id, ...readRecents(storage).filter(existing => existing !== id)].slice(
    0,
    MAX_RECENTS
  );
  try {
    storage?.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Not persisted (quota or disabled storage); the palette still works
  }
  return next;
};

// Stored ids that still name an entry (a page of a feature turned off, or a removed plugin, drops out).
export const recentEntries = (ids, entries) => {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return ids.map(id => byId.get(id)).filter(Boolean);
};
