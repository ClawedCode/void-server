// Harness catalog: what drives the model. Read-only, shipped with the code.
const NEUTRAL_SYSTEM_PROMPT = 'You are a text generator. Reply with the response only.';

const { deepFreeze } = require('./freeze');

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
    // Images go inline on stdin as one stream-json user message (base64 image blocks); tools stay off.
    imageInput: {
      kind: 'stream-json',
      setFlags: { '--input-format': 'stream-json', '--output-format': 'stream-json' },
      addArgs: ['--verbose'],
    },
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
    imageInput: null, // agy print mode has no way to attach an image
    bindings: [{ backend: 'antigravity-subscription' }],
    listModels: { args: ['models'], format: 'tsv' },
  },
  {
    id: 'codex',
    label: 'Codex',
    command: 'codex',
    packageId: 'codex',
    wire: ['openai'],
    headlessArgs: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--color', 'never'],
    isolatedCwd: true,
    promptDelivery: 'stdin',
    stdinMarker: '-', // appended as the final argv item so codex reads the prompt from stdin
    modelFlag: '--model',
    effortFlag: null,
    // `--image=<file>` per staged image, right after `exec`: --image takes several values, so it must be
    // followed by another flag, never by the `-` stdin marker.
    imageInput: { kind: 'file-flag', flag: '--image', joined: true, insertAt: 1 },
    bindings: [
      { backend: 'codex-subscription' },
      { backend: 'openai-api', credentialEnv: 'OPENAI_API_KEY' },
    ],
    listModels: null,
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    packageId: 'opencode',
    wire: [],
    // `opencode run` with the read-only plan agent, a private server (not the shared background service) and the
    // session kept out of session lists. The message comes from stdin, so no prompt text is ever parsed as a flag.
    // Never add --auto (auto-approves permissions; safety.js refuses it).
    headlessArgs: ['run', '--standalone', '--agent', 'plan', '--archived', '--format', 'default'],
    isolatedCwd: true,
    promptDelivery: 'stdin',
    modelFlag: '--model', // provider/model, as `opencode models` lists them
    effortFlag: null,
    imageInput: { kind: 'file-flag', flag: '--file' },
    // Text only, like every other harness: deny every tool (built-in and the user's MCP servers) through inline
    // config, which OpenCode applies over the user's own, and ignore project config in the working directory.
    bindings: [{
      backend: 'opencode-account',
      extraEnv: {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ tools: { '*': false }, permission: { '*': 'deny' } }),
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      },
    }],
    listModels: { args: ['models', '--standalone'], format: 'lines' },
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
    imageInput: { kind: 'wire' }, // each HTTP provider encodes images for its own API
    bindings: [],
    listModels: null,
  },
]);

const harnessById = (id) => HARNESSES.find((h) => h.id === id) || null;

module.exports = { HARNESSES, harnessById, NEUTRAL_SYSTEM_PROMPT };
