export const EMBED_PRESET_ID = 'ollama-embed';
export const TIERS = ['light', 'medium', 'deep'];

// Embeddings-only rule: the `ollama-embed` preset, or any preset whose every tier model name contains "embed".
export const isEmbeddingsOnly = (id, preset) => {
  if (id === EMBED_PRESET_ID) return true;
  const names = Object.values(preset.models || {}).filter(Boolean);
  return names.length > 0 && names.every(m => m.toLowerCase().includes('embed'));
};

// [id, preset] pairs a user can pick for chat: enabled, not embeddings-only.
export const chatPresetOptions = presets =>
  Object.entries(presets || {}).filter(([id, p]) => p.enabled && !isEmbeddingsOnly(id, p));

// Button label for a readiness fix ({ kind, runtime?, package? }); shared by the banner and the dashboard.
export const fixLabel = fix => {
  if (fix?.kind === 'startRuntime') return `Start ${fix.runtime}`;
  if (fix?.kind === 'installPackage') return `Install ${fix.package}`;
  if (fix?.kind === 'signIn') return `Sign in to ${fix.package}`;
  return 'Open AI settings';
};
