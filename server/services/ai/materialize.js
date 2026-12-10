// Turns a user preset (harness + backend + models) into the concrete spawn recipe.
const path = require('path');
const { harnessById: defaultHarnessById } = require('./harnesses');
const { backendById } = require('./backends');
const { compatible } = require('./compat');
const { findUnsafeArgs } = require('./safety');
const { ollamaEndpoint } = require('./runtimes/ollama');

const HARNESS_CWD = path.resolve(__dirname, '../../../data/cache/harness-cwd');
const API_KEY_REF = '$apiKey';

const fail = (code, error) => ({ ok: false, code, error });

const runtimeEndpoint = (runtime) => {
  if (!runtime) return null;
  if (runtime.endpoint) return runtime.endpoint;
  return runtime.port ? `http://127.0.0.1:${runtime.port}` : null;
};

// Ollama resolves through one function so materialize, embeddings and status agree.
const pickEndpoint = (preset, backend, runtimes, env) =>
  preset.endpoint
  || (backend.runtimeId === 'ollama' && ollamaEndpoint(env, runtimes?.ollama))
  || (backend.envOverride && env[backend.envOverride])
  || runtimeEndpoint(runtimes?.[backend.runtimeId])
  || backend.defaultEndpoint
  || null;

const pickWire = (harness, backend, binding) => {
  if (harness.id === 'direct') {
    if (backend.family === 'local' && backend.wire.includes('openai')) return 'openai';
    return harness.wire.find((w) => backend.wire.includes(w)) || null;
  }
  return binding?.wire || harness.wire.find((w) => backend.wire.includes(w)) || harness.wire[0] || null;
};

// Presets carry no user argv: it could undo isolation. Only catalog args are used.
const materialize = (preset, { runtimes = {}, env = process.env, harnessById = defaultHarnessById } = {}) => {
  const harness = harnessById(preset?.harness);
  if (!harness) return fail('UNKNOWN_HARNESS', `Unknown harness: ${preset?.harness}`);
  const backend = backendById(preset.backend);
  if (!backend) return fail('UNKNOWN_BACKEND', `Unknown backend: ${preset.backend}`);

  const compat = compatible(harness, backend);
  if (!compat.ok) return fail('INCOMPATIBLE', compat.reason);
  const binding = compat.binding;

  if (backend.credential?.required && !preset.apiKey) {
    return fail('CREDENTIAL_REQUIRED', `${backend.label} needs an API key.`);
  }

  if (preset.endpoint != null && typeof preset.endpoint !== 'string') {
    return fail('INVALID_ENDPOINT', 'Endpoint must be a string.');
  }
  let endpoint = pickEndpoint(preset, backend, runtimes, env);
  if (!endpoint && backend.family !== 'subscription') {
    return fail('ENDPOINT_REQUIRED', `${backend.label} needs an endpoint URL.`);
  }
  const wire = pickWire(harness, backend, binding);
  if (harness.id === 'direct' && wire === 'openai' && backend.openaiPath) {
    const base = endpoint.replace(/\/+$/, '');
    endpoint = base.endsWith(backend.openaiPath) ? base : base + backend.openaiPath;
  }

  const resolvedEnv = {};
  if (binding?.baseUrlEnv && endpoint) resolvedEnv[binding.baseUrlEnv] = endpoint;
  if (binding?.credentialEnv) resolvedEnv[binding.credentialEnv] = API_KEY_REF;
  Object.assign(resolvedEnv, binding?.extraEnv);

  const args = [
    ...harness.headlessArgs,
    ...(binding?.extraArgs ?? []),
  ];
  const unsafe = findUnsafeArgs(args);
  if (unsafe.length) return fail('UNSAFE_ARGS', `Forbidden arguments: ${unsafe.join(' ')}`);

  return {
    ok: true,
    resolved: {
      command: harness.command,
      args,
      env: resolvedEnv,
      modelEnv: [...(binding?.modelEnv ?? [])],
      endpoint: endpoint ?? null,
      wire,
      cwd: harness.isolatedCwd ? HARNESS_CWD : null,
      harness: harness.id,
      backend: backend.id,
    },
  };
};

// Substitute the '$apiKey' reference at spawn time. An empty key falls back to the backend placeholder.
const resolveSecrets = (resolved, preset) => {
  const backend = backendById(resolved.backend);
  const key = preset?.apiKey || backend?.credential?.placeholder || '';
  return Object.fromEntries(Object.entries(resolved.env).map(([k, v]) => [k, v === API_KEY_REF ? key : v]));
};

module.exports = { materialize, resolveSecrets, HARNESS_CWD };
