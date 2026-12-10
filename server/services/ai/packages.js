// Package catalog: binaries to detect, install or update. Read-only.
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
};

const PACKAGES = deepFreeze([
  {
    id: 'claude', label: 'Claude Code CLI', command: 'claude', versionArgs: ['--version'],
    install: { kind: 'npm', package: '@anthropic-ai/claude-code' }, selfUpdate: ['update'],
    signIn: { args: [], docsUrl: 'https://docs.anthropic.com/en/docs/claude-code' },
  },
  {
    id: 'antigravity', label: 'Antigravity CLI', command: 'agy', aliases: ['antigravity'],
    versionArgs: ['--version'],
    install: { kind: 'script', url: 'https://antigravity.google/cli/install.sh' },
    selfUpdate: ['update'], signIn: { args: ['login'] },
  },
  {
    id: 'codex', label: 'Codex CLI', command: 'codex', versionArgs: ['--version'],
    install: { kind: 'npm', package: '@openai/codex' }, signIn: { args: ['login'] },
  },
  {
    id: 'ollama', label: 'Ollama', command: 'ollama', versionArgs: ['--version'],
    install: { kind: 'brew', formula: 'ollama', platforms: ['darwin'] },
    note: 'Also available via docker compose',
  },
]);

const packageById = (id) => PACKAGES.find((p) => p.id === id) || null;

module.exports = { PACKAGES, packageById };
