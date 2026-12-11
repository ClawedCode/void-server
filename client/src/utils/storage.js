// Safe Web Storage (localStorage / sessionStorage). Import `local` or `session`; never touch
// window.localStorage directly in new code.
//
//   local.get(key, fallback, { version })  JSON value stored under `void:<key>`, or fallback
//   local.set(key, value, { version })     true when stored
//   local.remove(key)                      true when removed
//   local.raw.get/set/remove(key)          plain strings under the exact key, for keys that predate
//                                          this module (they keep their names so saved values survive)
//
// Values are stored as {"v": version, "value": ...}. A value written by another version (bump
// `version` when its shape changes), malformed JSON, or a value without the envelope reads as the
// fallback, so callers never see a shape they do not expect.
//
// Why there is a try here: the house rule is no try/catch where avoidable, but Web Storage is the one
// API where it is not. Merely reading window.localStorage throws a SecurityError when site data is
// blocked, getItem/setItem throw in some private modes, and setItem throws QuotaExceededError when
// full. None of this can be feature-detected without making the call, so every access goes through
// the single `attempt` below and failures become fallbacks.

export const STORAGE_PREFIX = 'void:';

const attempt = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

export const parseJson = (text, fallback) =>
  typeof text === 'string' ? attempt(() => JSON.parse(text), fallback) : fallback;

const isEnvelope = record =>
  record !== null && typeof record === 'object' && !Array.isArray(record) && 'value' in record;

// getArea returns the Storage to use; it is called at each access (lazily, so importing this module
// under Node or before the DOM exists is fine).
export const createStorage = getArea => {
  const withArea = (fn, fallback) =>
    attempt(() => {
      const area = getArea();
      return area ? fn(area) : fallback;
    }, fallback);

  const raw = {
    get: key => withArea(area => area.getItem(key), null),
    set: (key, text) =>
      withArea(area => {
        area.setItem(key, text);
        return true;
      }, false),
    remove: key =>
      withArea(area => {
        area.removeItem(key);
        return true;
      }, false),
  };

  return {
    raw,
    get(key, fallback, { version = 1 } = {}) {
      const record = parseJson(raw.get(STORAGE_PREFIX + key), null);
      return isEnvelope(record) && record.v === version ? record.value : fallback;
    },
    set(key, value, { version = 1 } = {}) {
      const text = attempt(() => JSON.stringify({ v: version, value }), null);
      return text !== null && raw.set(STORAGE_PREFIX + key, text);
    },
    remove: key => raw.remove(STORAGE_PREFIX + key),
  };
};

export const local = createStorage(() => globalThis.localStorage);
export const session = createStorage(() => globalThis.sessionStorage);
