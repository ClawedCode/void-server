// Package catalog: binaries to detect, install or update. Read-only.
const { deepFreeze } = require('./freeze');

const PACKAGES = deepFreeze([
  {
    id: 'claude', label: 'Claude Code CLI', command: 'claude', versionArgs: ['--version'],
    install: { kind: 'npm', package: '@anthropic-ai/claude-code' }, selfUpdate: ['update'],
    signIn: { args: ['auth', 'login'], docsUrl: 'https://docs.anthropic.com/en/docs/claude-code' },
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
    id: 'opencode', label: 'OpenCode CLI', command: 'opencode', versionArgs: ['--version'],
    install: { kind: 'npm', package: '@opencode/cli' }, signIn: { args: ['auth', 'login'] },
  },
  {
    id: 'ollama', label: 'Ollama', command: 'ollama', versionArgs: ['--version'],
    install: { kind: 'brew', formula: 'ollama', platforms: ['darwin'] },
    note: 'Also available via docker compose',
  },
]);

const packageById = (id) => PACKAGES.find((p) => p.id === id) || null;

module.exports = { PACKAGES, packageById };
