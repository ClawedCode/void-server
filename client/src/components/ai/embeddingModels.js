// What the embeddings assignment shows about a model, from GET /api/memories/embedding/models:
// { embedding: [names Ollama has], catalog: [{ id, dimensions, context, matryoshka, note, installed }],
//   current: { model, dimensions }, configured: { "<model>": { dimensions } } }.

// The name memories record: trimmed, without Ollama's default `:latest` tag (as the server compares them)
export const normalizeModelName = name => {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return '';
  return trimmed.endsWith(':latest') ? trimmed.slice(0, -':latest'.length) : trimmed;
};

// Names for the model field: installed embedding models first, then the known ones not installed yet
export const modelSuggestions = models => {
  const installed = (models?.embedding || []).map(normalizeModelName);
  const known = (models?.catalog || []).map(m => m.id).filter(id => !installed.includes(id));
  return [...new Set([...installed, ...known])];
};

/**
 * About the model typed in the field: its catalog entry (or null for a model the server does not know),
 * whether Ollama has it (null when that is unknown), the sizes it can be shortened to and the size chosen
 * for it (null: native).
 */
export const modelInfo = (models, name) => {
  const model = normalizeModelName(name);
  const entry = (models?.catalog || []).find(m => m.id === model) || null;
  const listed = (models?.embedding || []).map(normalizeModelName);
  const reachable = Boolean(models) && !models.error;
  return {
    model,
    entry,
    installed: reachable ? listed.includes(model) : null,
    dimensionOptions: entry?.matryoshka || [],
    configured: models?.configured?.[model]?.dimensions ?? null,
  };
};

// One line about the model: size, how much it reads and whether it is installed
export const modelSummary = info => {
  if (!info.model) return '';
  const parts = info.entry
    ? [
        `${info.entry.dimensions} dimensions`,
        `reads up to ${info.entry.context} tokens`,
        info.entry.note,
      ]
    : ['Not a model this server knows: used at the size it returns'];
  if (info.installed === true) parts.push('installed');
  if (info.installed === false) parts.push('not installed: pull it in the Runtimes tab');
  return parts.join(' · ');
};
