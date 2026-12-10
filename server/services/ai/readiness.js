// Is a preset usable right now? Checks config, package, and runtime. Never probes sign-in state:
// sign-in problems surface from the run itself (see SIGN_IN_PATTERN).
const { harnessById } = require('./harnesses');
const { backendById } = require('./backends');
const { materialize } = require('./materialize');

const SIGN_IN_PATTERN = /not (logged|signed) in|please (log|sign) ?in|run .* login|unauthori[sz]ed|invalid api key/i;

const PROBE_TIMEOUT_MS = 2000;
const PROBE_TTL_MS = 5000;
const probeCache = new Map();
const resetProbeCache = () => probeCache.clear();

// Reachability of an OpenAI-compatible server: GET <endpoint>/models, bounded at 2 s, cached 5 s per endpoint.
// The key only goes in a header; it never reaches a log line or a reason.
const probeEndpoint = (endpoint, apiKey, { fetchImpl = (...a) => fetch(...a), now = Date.now } = {}) => {
  const hit = probeCache.get(endpoint);
  if (hit && now() - hit.at < PROBE_TTL_MS) return hit.value;
  for (const [k, v] of probeCache) if (now() - v.at >= PROBE_TTL_MS) probeCache.delete(k);
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const value = Promise.resolve()
    .then(() => fetchImpl(`${endpoint.replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }))
    .then((r) => (r?.ok ? { ok: true } : { ok: false, status: r?.status }), () => ({ ok: false }));
  probeCache.set(endpoint, { at: now(), value });
  return value;
};

const hostOf = (endpoint) => (URL.canParse(endpoint) ? new URL(endpoint).host : 'the configured endpoint');

// Until the package and runtime services exist, a missing source means "not checked".
const presetReadiness = async (preset, { packageStatus, runtimeProbe, runtimes = {}, fetchImpl, now } = {}) => {
  const checks = [];
  const result = (reason, fix) => ({ ready: false, checks, reason, fix });

  if (preset?.enabled === false) {
    checks.push({ id: 'enabled', label: 'Preset enabled', state: 'blocked' });
    return result('Preset is disabled', { kind: 'openSettings' });
  }

  const m = materialize(preset, { runtimes });
  if (!m.ok) {
    checks.push({ id: 'config', label: 'Configuration valid', state: 'blocked' });
    return result(m.error, { kind: 'openSettings' });
  }
  checks.push({ id: 'config', label: 'Configuration valid', state: 'ok' });

  const harness = harnessById(preset.harness);
  if (harness.packageId) {
    if (!packageStatus) {
      checks.push({ id: 'package', label: `${harness.label} (not checked)`, state: 'ok' });
    } else {
      const status = await packageStatus(harness.packageId);
      if (status?.installed === false) {
        checks.push({ id: 'package', label: `${harness.label} installed`, state: 'todo' });
        return result(`${harness.label} is not installed`, { kind: 'installPackage', package: harness.packageId });
      }
      checks.push({ id: 'package', label: `${harness.label} installed`, state: 'ok' });
    }
  }

  const backend = backendById(preset.backend);
  // R34: a runtime backend with its own endpoint (e.g. a remote Ollama) is checked at that endpoint, not through the
  // local runtime probe, which would report on the local runtime instead.
  const ownEndpoint = !!backend.runtimeId && typeof preset.endpoint === 'string' && preset.endpoint.trim() !== '';
  if (backend.runtimeId && !ownEndpoint) {
    const name = backend.label.replace(/\s*\(.*\)$/, '');
    // A missing probe, or one that returns undefined for runtimes it doesn't manage, means "not checked".
    // null is different: it means a managed runtime that is not usable (not installed / unsupported).
    const probe = runtimeProbe ? await runtimeProbe(backend.runtimeId) : undefined;
    if (probe === undefined) {
      checks.push({ id: 'runtime', label: `${name} (not checked)`, state: 'ok' });
    } else {
      const state = probe?.state;
      if (state !== 'ready') {
        const label = `${name} ready`;
        if (state === 'loading') {
          checks.push({ id: 'runtime', label, state: 'todo' });
          return result(`${name} is loading`, null);
        }
        if (state === 'stopped') {
          checks.push({ id: 'runtime', label, state: 'todo' });
          return result(`${name} is stopped`, { kind: 'startRuntime', runtime: backend.runtimeId });
        }
        checks.push({ id: 'runtime', label, state: 'blocked' });
        return result(`${name} is ${state || 'unavailable'}`, { kind: 'openSettings' });
      }
      checks.push({ id: 'runtime', label: `${name} ready`, state: 'ok' });
    }
  }

  if (backend.catalog === 'probe' && (!backend.runtimeId || ownEndpoint) && m.resolved.endpoint) {
    const host = hostOf(m.resolved.endpoint);
    const label = `${host} reachable`;
    // Runtime backends speak OpenAI under openaiPath (/v1); a harness wire's resolved endpoint may not include it.
    const base = m.resolved.endpoint.replace(/\/+$/, '');
    const probeBase = backend.openaiPath && !base.endsWith(backend.openaiPath) ? base + backend.openaiPath : base;
    const probed = await probeEndpoint(probeBase, preset.apiKey, { fetchImpl, now });
    if (!probed.ok) {
      checks.push({ id: 'endpoint', label, state: 'blocked' });
      const reason = probed.status
        ? `${host} is not responding OK (HTTP ${probed.status}). Check the endpoint and API key.`
        : `Cannot reach ${host}. Check that the server is running and the endpoint is right.`;
      return result(reason, { kind: 'openSettings' });
    }
    checks.push({ id: 'endpoint', label, state: 'ok' });
  }

  return { ready: true, checks, reason: null, fix: null };
};

module.exports = { presetReadiness, SIGN_IN_PATTERN, resetProbeCache };
