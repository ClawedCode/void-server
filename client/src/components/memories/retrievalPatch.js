// Pure helper for the recall settings form: the fields of `next` that differ from `current`, grouped the way
// PUT /api/memories/retrieval takes them ({ graph: { hops: 2 }, ... }). Unchanged groups are left out.
export const retrievalPatch = (current, next) => {
  if (!current || !next) return {};
  const patch = {};
  for (const [group, values] of Object.entries(next)) {
    for (const [key, value] of Object.entries(values || {})) {
      if (current[group]?.[key] !== value) {
        patch[group] = { ...patch[group], [key]: value };
      }
    }
  }
  return patch;
};
