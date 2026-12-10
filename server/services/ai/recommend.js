// Pure hardware -> local setup recommendation. First matching rung wins.
const EMBEDDING_MODEL = 'nomic-embed-text';

// Ordered ladder; edit here. Ollama tags verified against ollama.com/library.
const RECOMMENDATION_LADDER = [
  {
    id: 'splash-mini',
    when: (c, o) => !!o.splashSupported && c.totalMemoryGb >= 32,
    runtime: 'splash', model: 'inkling2-mini', modelLabel: 'Inkling 2 Mini', downloadBytes: 17e9,
    harness: 'claude', presetId: 'claude-splash', presetName: 'Claude Code · Splash · Inkling 2 Mini',
    alternatives: [{ harness: 'direct', presetId: 'splash-direct' }],
    reason: 'Your Mac has enough memory to run Inkling 2 Mini locally through Splash.',
    warning: null,
  },
  {
    id: 'ollama-gemma4-12b',
    when: (c) => !!c.appleSilicon && c.totalMemoryGb >= 24,
    runtime: 'ollama', model: 'gemma4:12b', modelLabel: 'Gemma 4 12B', downloadBytes: 8e9,
    harness: 'direct', presetId: 'ollama', presetName: 'Ollama · Gemma 4 12B',
    alternatives: [{ harness: 'claude', presetId: 'claude-ollama' }],
    reason: 'Apple Silicon with 24 GB or more runs Gemma 4 12B well through Ollama.',
    warning: null,
  },
  {
    id: 'ollama-qwen25-14b',
    when: (c) => (c.cuda?.status === 'available' && c.cuda.maxVramGb >= 16) || c.totalMemoryGb >= 32,
    runtime: 'ollama', model: 'qwen2.5:14b-instruct', modelLabel: 'Qwen 2.5 14B Instruct', downloadBytes: 9e9,
    harness: 'direct', presetId: 'ollama', presetName: 'Ollama · Qwen 2.5 14B',
    alternatives: [{ harness: 'claude', presetId: 'claude-ollama' }],
    reason: 'Your GPU memory or RAM is enough for a 14B model through Ollama.',
    warning: null,
  },
  {
    id: 'ollama-qwen25-7b',
    when: () => true,
    runtime: 'ollama', model: 'qwen2.5:7b-instruct', modelLabel: 'Qwen 2.5 7B Instruct', downloadBytes: 4.7e9,
    harness: 'direct', presetId: 'ollama', presetName: 'Ollama · Qwen 2.5 7B',
    alternatives: [{ harness: 'claude', presetId: 'claude-ollama' }],
    reason: 'A compact 7B model is the safest fit for this machine.',
    warning: 'No capable GPU detected: CPU-only generation will be slow.',
  },
];

const recommend = (caps = {}, { splashSupported = false } = {}) => {
  const rung = RECOMMENDATION_LADDER.find((r) => r.when(caps, { splashSupported }));
  const { when, ...rest } = rung;
  return { ...rest, embeddingModel: EMBEDDING_MODEL };
};

module.exports = { recommend, RECOMMENDATION_LADDER, EMBEDDING_MODEL };
