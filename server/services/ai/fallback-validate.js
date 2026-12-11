// Validates a preset's `fallbacks` list before it is saved: shape, no self-reference, every id exists,
// no cycle through other presets' fallbacks, and each fallback's models are offered by its provider.
// When a provider's model list can't be fetched the list is accepted with a warning instead.
const { PRESET_ID_RE } = require('./constants');

const MAX_FALLBACKS = 5;

const fail = (code, error) => ({ ok: false, code, error });

const fallbacksOf = (presets, id, override) => {
  if (id === override.id) return override.fallbacks;
  const list = Object.hasOwn(presets, id) ? presets[id]?.fallbacks : undefined;
  return Array.isArray(list) ? list : [];
};

// Depth-first search from the preset's new fallbacks; returns the path back to `id`, or null.
const findCycle = (id, fallbacks, presets) => {
  const override = { id, fallbacks };
  const seen = new Set();
  const walk = (node, path) => {
    if (node === id) return [...path, node];
    if (seen.has(node)) return null;
    seen.add(node);
    for (const next of fallbacksOf(presets, node, override)) {
      const found = walk(next, [...path, node]);
      if (found) return found;
    }
    return null;
  };
  for (const first of fallbacks) {
    const found = walk(first, [id]);
    if (found) return found;
  }
  return null;
};

const modelsOf = (preset) => [...new Set(Object.values(preset?.models || {}).filter((m) => typeof m === 'string' && m))];

const validateFallbacks = async ({ id, fallbacks, presets, listModels }) => {
  if (fallbacks === null || fallbacks === undefined) return { ok: true, fallbacks: [], warnings: [] };
  if (!Array.isArray(fallbacks) || !fallbacks.every((f) => typeof f === 'string' && PRESET_ID_RE.test(f))) {
    return fail('INVALID_FALLBACKS', 'Fallbacks must be a list of preset ids');
  }
  if (new Set(fallbacks).size !== fallbacks.length) return fail('INVALID_FALLBACKS', 'Fallbacks must not repeat a preset');
  if (fallbacks.length > MAX_FALLBACKS) return fail('INVALID_FALLBACKS', `At most ${MAX_FALLBACKS} fallbacks`);
  if (fallbacks.includes(id)) return fail('FALLBACK_SELF', 'A preset cannot fall back to itself');
  const missing = fallbacks.find((f) => !Object.hasOwn(presets, f));
  if (missing) return fail('FALLBACK_UNKNOWN', `Unknown fallback preset: ${missing}`);
  const cycle = findCycle(id, fallbacks, presets);
  if (cycle) return fail('FALLBACK_CYCLE', `Fallbacks would loop: ${cycle.join(' → ')}`);

  const warnings = [];
  for (const fb of fallbacks) {
    if (presets[fb]?.enabled === false) warnings.push(`Fallback "${fb}" is disabled and will be skipped until it is enabled`);
    const wanted = modelsOf(presets[fb]);
    if (!wanted.length) continue;
    const listed = await Promise.resolve()
      .then(() => listModels(fb))
      .catch((err) => ({ success: false, error: err?.message || String(err) }));
    if (!listed?.success) {
      warnings.push(`Could not list models for "${fb}" (${listed?.error || 'unknown error'}); saved without checking them`);
      continue;
    }
    const offered = new Set((listed.models || []).map((m) => (typeof m === 'string' ? m : m?.model)));
    const absent = wanted.find((m) => !offered.has(m));
    if (absent) return fail('FALLBACK_MODEL_UNAVAILABLE', `Fallback "${fb}" uses model "${absent}", which its provider does not list`);
  }
  return { ok: true, fallbacks, warnings };
};

module.exports = { validateFallbacks, MAX_FALLBACKS };
