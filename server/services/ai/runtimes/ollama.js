// Ollama runtime: endpoint resolution and a cached status probe. void-server never installs or starts Ollama.
const DEFAULT_ENDPOINT = 'http://127.0.0.1:11434';
const PROBE_TIMEOUT_MS = 2000;
const CACHE_TTL_MS = 5000;

// OLLAMA_URL (without a trailing /v1), then the saved runtime setting, then the local default.
const ollamaEndpoint = (env = process.env, settings) => {
  const raw = env?.OLLAMA_URL || settings?.endpoint || DEFAULT_ENDPOINT;
  return String(raw).replace(/\/+$/, '').replace(/\/v1$/, '');
};

const startHintFor = (platform = process.platform) =>
  platform === 'darwin' ? 'Open the Ollama app or run: brew services start ollama' : 'docker compose --profile ollama up -d';

// Split userinfo out of the URL: the clean URL is safe to show, the header carries any credentials.
const splitCredentials = (endpoint) => {
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (!url || (!url.username && !url.password)) return { clean: endpoint, headers: {} };
  const auth = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
  url.username = '';
  url.password = '';
  return { clean: url.href.replace(/\/+$/, ''), headers: { Authorization: `Basic ${Buffer.from(auth).toString('base64')}` } };
};

const defaults = () => ({
  fetchImpl: (...args) => fetch(...args),
  getSettings: () => require('../config-store').getRuntimeSettings('ollama'),
  env: process.env,
  platform: process.platform,
  now: () => Date.now(),
});
let deps = defaults();
let cache = null;

const setOllamaDeps = (next) => { deps = { ...deps, ...next }; cache = null; };
const resetOllamaDeps = () => { deps = defaults(); cache = null; };
const invalidateOllamaStatus = () => { cache = null; };

const probe = async () => {
  const { clean, headers } = splitCredentials(ollamaEndpoint(deps.env, deps.getSettings()));
  const get = (path) => deps.fetchImpl(`${clean}${path}`, { headers, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  const [version, tags] = await Promise.all([get('/api/version'), get('/api/tags')]);
  const running = !!(version || tags);
  return {
    state: running ? 'running' : 'stopped',
    version: version?.version ?? null,
    endpoint: clean,
    models: Array.isArray(tags?.models) ? tags.models.map((m) => m.name).filter(Boolean) : [],
    startHint: startHintFor(deps.platform),
  };
};

// Caches the in-flight promise so concurrent cold calls share one probe.
const ollamaStatus = () => {
  if (cache && deps.now() - cache.at < CACHE_TTL_MS) return cache.value;
  const entry = { at: deps.now(), value: probe() };
  cache = entry;
  return entry.value;
};

// Readiness vocabulary: { state: 'ready' | 'stopped', models }.
const ollamaProbeForReadiness = async () => {
  const status = await ollamaStatus();
  return { state: status.state === 'running' ? 'ready' : 'stopped', models: status.models };
};

module.exports = {
  ollamaEndpoint, ollamaStatus, ollamaProbeForReadiness, startHintFor,
  invalidateOllamaStatus, setOllamaDeps, resetOllamaDeps, DEFAULT_ENDPOINT,
};
