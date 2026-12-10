// Harness catalog: what drives the model. Read-only, shipped with the code.
const NEUTRAL_SYSTEM_PROMPT = 'You are a text generator. Reply with the response only.';

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
};

const HARNESSES = deepFreeze([
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    packageId: 'claude',
    wire: ['anthropic'],
    headlessArgs: ['-p', '--tools', '', '--disable-slash-commands', '--strict-mcp-config',
      '--no-session-persistence', '--output-format', 'text',
      '--system-prompt', NEUTRAL_SYSTEM_PROMPT],
    isolatedCwd: true,
    promptDelivery: 'stdin',
    modelFlag: '--model',
    effortFlag: null,
    bindings: [
      { backend: 'claude-subscription', extraArgs: ['--setting-sources', ''] },
      { backend: 'anthropic-api', credentialEnv: 'ANTHROPIC_API_KEY', extraArgs: ['--bare'] },
      {
        wire: 'anthropic', local: true, extraArgs: ['--bare'],
        baseUrlEnv: 'ANTHROPIC_BASE_URL', credentialEnv: 'ANTHROPIC_API_KEY',
        modelEnv: ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
          'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'],
        extraEnv: {
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          API_TIMEOUT_MS: '3600000',
          CLAUDE_CODE_MAX_RETRIES: '0',
        },
      },
    ],
    listModels: null,
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    command: 'agy',
    aliases: ['antigravity'],
    packageId: 'antigravity',
    wire: [],
    // Pinned form: argv = headlessArgs + single last token `--print=<prompt>`.
    // Never add --sandbox or --disable-slash-commands (the latter disables plan mode).
    headlessArgs: ['--mode', 'plan'],
    isolatedCwd: true,
    promptDelivery: 'argValue',
    printFlag: '--print',
    modelFlag: '--model',
    effortFlag: '--effort',
    defaultTimeoutMs: 120000,
    bindings: [{ backend: 'antigravity-subscription' }],
    listModels: { args: ['models'], format: 'tsv' },
  },
  {
    id: 'codex',
    label: 'Codex',
    command: 'codex',
    packageId: 'codex',
    wire: ['openai'],
    headlessArgs: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--color', 'never'],
    isolatedCwd: true,
    promptDelivery: 'stdin',
    stdinMarker: '-', // appended as the final argv item so codex reads the prompt from stdin
    modelFlag: '--model',
    effortFlag: null,
    bindings: [
      { backend: 'codex-subscription' },
      { backend: 'openai-api', credentialEnv: 'OPENAI_API_KEY' },
    ],
    listModels: null,
  },
  {
    id: 'direct',
    label: 'Built-in',
    command: null,
    packageId: null,
    wire: ['openai', 'anthropic', 'gemini'],
    headlessArgs: [],
    isolatedCwd: false,
    promptDelivery: 'stdin',
    modelFlag: null,
    effortFlag: null,
    bindings: [],
    listModels: null,
  },
]);

const harnessById = (id) => HARNESSES.find((h) => h.id === id) || null;

module.exports = { HARNESSES, harnessById, NEUTRAL_SYSTEM_PROMPT };
