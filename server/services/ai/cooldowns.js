// In-memory cooldowns: after a rate or usage limit a preset is skipped until its wait passes.
// Lost on restart by design; a provider that is still limited answers with a fresh wait.
const DEFAULT_COOLDOWN_MS = Object.freeze({ 'rate-limit': 60 * 1000, 'usage-limit': 15 * 60 * 1000 });
const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MESSAGE_MAX = 200;

const createCooldowns = ({ now = () => Date.now() } = {}) => {
  const entries = new Map();

  const live = (presetId) => {
    const e = entries.get(presetId);
    if (!e) return null;
    if (e.until <= now()) {
      entries.delete(presetId);
      return null;
    }
    return e;
  };

  const view = (e) => ({ presetId: e.presetId, kind: e.kind, until: e.until, remainingMs: e.until - now(), message: e.message });

  const set = (presetId, { kind, waitMs, message = '' } = {}) => {
    if (!Object.hasOwn(DEFAULT_COOLDOWN_MS, kind)) return null;
    const wait = Number.isFinite(waitMs) && waitMs >= 0 ? waitMs : DEFAULT_COOLDOWN_MS[kind];
    const until = now() + Math.min(wait, MAX_COOLDOWN_MS);
    const current = live(presetId);
    if (current && current.until >= until) return view(current);
    const entry = { presetId, kind, until, message: String(message).slice(0, MESSAGE_MAX) };
    entries.set(presetId, entry);
    return view(entry);
  };

  const get = (presetId) => {
    const e = live(presetId);
    return e ? view(e) : null;
  };

  const list = () => [...entries.keys()].map(live).filter(Boolean).sort((a, b) => a.until - b.until).map(view);

  const clear = (presetId) => entries.delete(presetId);

  return { set, get, list, clear };
};

// The app-wide instance used by ai-provider and /api/ai/cooldowns.
const cooldowns = createCooldowns();

module.exports = { createCooldowns, cooldowns, DEFAULT_COOLDOWN_MS };
