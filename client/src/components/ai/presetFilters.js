export const EMBED_PRESET_ID = 'ollama-embed';

// Embeddings-only rule: the `ollama-embed` preset, or any preset whose every tier model name contains "embed".
export const isEmbeddingsOnly = (id, preset) => {
  if (id === EMBED_PRESET_ID) return true;
  const names = Object.values(preset.models || {}).filter(Boolean);
  return names.length > 0 && names.every(m => m.toLowerCase().includes('embed'));
};

// [id, preset] pairs a user can pick for chat: enabled, not embeddings-only.
export const chatPresetOptions = presets =>
  Object.entries(presets || {}).filter(([id, p]) => p.enabled && !isEmbeddingsOnly(id, p));
