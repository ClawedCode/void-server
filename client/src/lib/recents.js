// Recently used command palette entries: a short list of entry ids (never labels or paths) in
// localStorage, newest first. Storage failures and foreign values are handled by utils/storage.js.
import { createStorage, local, parseJson } from '../utils/storage.js';

export const RECENTS_KEY = 'void-command-palette-recent';
export const MAX_RECENTS = 8;
const MAX_ID_LENGTH = 200;

const isId = id => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH;

// No storage given means the browser's localStorage, read lazily so blocked site data cannot throw.
const areaOf = storage => (storage === undefined ? local.raw : createStorage(() => storage).raw);

export const readRecents = (storage = undefined) => {
  // The value may be anything another version wrote
  const parsed = parseJson(areaOf(storage).get(RECENTS_KEY), []);
  return Array.isArray(parsed) ? [...new Set(parsed.filter(isId))].slice(0, MAX_RECENTS) : [];
};

// Moves (or adds) id to the front and saves; returns the new list even when it could not be saved.
export const pushRecent = (storage, id) => {
  const next = [id, ...readRecents(storage).filter(existing => existing !== id)].slice(
    0,
    MAX_RECENTS
  );
  // Not persisted when storage is full or disabled; the palette still works
  areaOf(storage).set(RECENTS_KEY, JSON.stringify(next));
  return next;
};

// Stored ids that still name an entry (a page of a feature turned off, or a removed plugin, drops out).
export const recentEntries = (ids, entries) => {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return ids.map(id => byId.get(id)).filter(Boolean);
};
