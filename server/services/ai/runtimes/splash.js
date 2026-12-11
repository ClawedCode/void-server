// Managed Splash runtime: pinned, SHA-256-verified download, model preparation and PM2 supervision.
// Everything happens on explicit user actions (plus the opt-in "start with void-server" toggle).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../../../utils/data-dir');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { runStreaming } = require('../jobs');
const configStore = require('../config-store');
const systemCapabilities = require('../system-capabilities');
const pm2Control = require('./pm2-control');

const SPLASH_VERSION = '1.7.8';
const SPLASH_ASSET_URL = 'https://github.com/incoai/splash/releases/download/1.7.8/splash-1.7.8-arm64-macos26.tar.gz';
const SPLASH_ASSET_SHA256 = '6d92a0fdf7b4347e19290519750496b11f365ee4033ed5fdb457a72dc63fa1c2';
const SPLASH_ASSET_BYTES = 2 * 1024 ** 3; // approximate; the spec pins no size
const SPLASH_PM2_NAME = 'void-splash';
const SPLASH_CONTEXT_WINDOWS = [65536, 131072, 262144, 524288, 1000000];
const DISK_MARGIN = 1.1;
const GB = 1024 ** 3;

const SPLASH_MODELS = {
  'inkling2-mini': {
    label: 'Inkling 2 Mini',
    repo: 'unsloth/Inkling-2-Mini-GGUF:UD-Q4_K_M',
    revision: '8078d149286eec7193795413b9e0643da6d11fa1',
    license: 'Apache-2.0',
    downloadBytes: 17 * GB,
  },
  'qwen4-35b-a3b': {
    label: 'Qwen4-35B-A3B',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M',
    revision: '85a51187d937d87d799be9a10fa30732ee31432c',
    license: 'Apache-2.0',
    note: 'Its draft model card states no license.',
    downloadBytes: 36 * GB,
  },
};

const { PROXY_VARS } = require('../constants');
const CLEAN_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const PROBE_TTL_MS = 5000;

const defaultDeps = () => ({
  dataDir: DATA_DIR,
  fetch: (...a) => fetch(...a),
  runStreaming,
  statfs: (p) => fs.promises.statfs(p),
  pm2: pm2Control,
  detect: () => systemCapabilities.detect(),
  getSettings: () => configStore.getRuntimeSettings('splash'),
  setSettings: (patch) => configStore.setRuntimeSettings('splash', patch),
  procEnv: () => process.env,
  expectedSha256: SPLASH_ASSET_SHA256, // overridable only so tests can verify the happy path offline
});
let deps = defaultDeps();
const setSplashDeps = (patch) => { deps = { ...deps, ...patch }; clearProbeCache(); };
const resetSplashDeps = () => { deps = defaultDeps(); clearProbeCache(); };

// ---------------------------------------------------------------------------
// Paths (server-side only; never returned to clients)
// ---------------------------------------------------------------------------

const cacheDir = () => path.join(deps.dataDir, 'cache', 'runtimes', 'splash');
const homeDir = () => path.join(cacheDir(), 'home');
const runtimeDir = (version = SPLASH_VERSION) => path.join(cacheDir(), `runtime-${version}`);
const activeVersionFile = () => path.join(cacheDir(), 'active-version');

const installedVersion = () => {
  if (!fs.existsSync(activeVersionFile())) return null;
  const version = fs.readFileSync(activeVersionFile(), 'utf8').trim();
  return version && fs.existsSync(runtimeDir(version)) ? version : null;
};

const preparedFile = (version) => path.join(runtimeDir(version), 'prepared-models.json');

const preparedModels = (version = installedVersion()) => {
  if (!version || !fs.existsSync(preparedFile(version))) return [];
  let list = [];
  // A corrupt file reads as "nothing prepared" rather than breaking status.
  try { list = JSON.parse(fs.readFileSync(preparedFile(version), 'utf8')); } catch { list = []; }
  return Array.isArray(list) ? list.filter((id) => Object.hasOwn(SPLASH_MODELS, id)) : [];
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const versionAtLeast = (version, min) => {
  const a = String(version || '').split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < b.length; i++) {
    const x = a[i] || 0;
    if (x !== b[i]) return x > b[i];
  }
  return true;
};

async function supportsSplash(info) {
  const { platform, arch, macVersion, cpuModel } = info || await (async () => {
    const caps = await deps.detect();
    return { platform: caps.platform, arch: caps.arch, macVersion: caps.macosVersion, cpuModel: caps.chip };
  })();
  if (platform !== 'darwin' || arch !== 'arm64') return false;
  if (!versionAtLeast(macVersion, '26.4')) return false;
  return !/\bApple M[12]\b/i.test(cpuModel || '');
}

function recommendedSplashContext(totalMemoryGb) {
  if (totalMemoryGb >= 128) return 1000000;
  if (totalMemoryGb >= 64) return 524288;
  if (totalMemoryGb >= 48) return 262144;
  return 65536;
}

// env -i style assignments for every Splash step.
const cleanEnvAssignments = () => [
  `HOME=${homeDir()}`,
  `PATH=${CLEAN_PATH}`,
  `HF_HOME=${path.join(homeDir(), '.cache', 'huggingface')}`,
  'HF_HUB_DISABLE_IMPLICIT_TOKEN=1',
];

// Arguments to /usr/bin/env. Everything before `--model` is the ownership prefix.
function splashLaunchArgs(version, modelId, context, port) {
  if (!Object.hasOwn(SPLASH_MODELS, modelId)) throw new Error(`"${modelId}" is not a supported Splash model`);
  const model = SPLASH_MODELS[modelId];
  const runtime = runtimeDir(version);
  return [
    '-i', ...cleanEnvAssignments(),
    path.join(runtime, 'python', 'bin', 'python3'), path.join(runtime, 'install', 'launcher.py'), 'serve',
    '--model', model.repo, '--revision', model.revision,
    '--host', '127.0.0.1', '--port', String(port),
    '--served-model-name', modelId, '--announce-served-name',
    '--max-context', String(context), '--offline', '--persistent-cache',
  ];
}

// Ours: an `env -i` launch whose runtime path points into our cache (any version, so a version
// bump never orphans the old process).
const isOurLaunch = (pm2Args) => {
  if (!Array.isArray(pm2Args) || pm2Args[0] !== '-i') return false;
  const base = cacheDir() + path.sep;
  return pm2Args.some((python) => {
    if (typeof python !== 'string' || !python.startsWith(`${base}runtime-`) || !python.endsWith(`${path.sep}python${path.sep}bin${path.sep}python3`)) return false;
    const runtime = python.slice(0, -`${path.sep}python${path.sep}bin${path.sep}python3`.length);
    return path.dirname(runtime) === cacheDir() && pm2Args.includes(path.join(runtime, 'install', 'launcher.py'));
  });
};

const portOf = (pm2Args) => {
  const i = Array.isArray(pm2Args) ? pm2Args.indexOf('--port') : -1;
  return i === -1 ? null : pm2Args[i + 1];
};

const connectionRefused = (error) => {
  const code = error?.code || error?.cause?.code;
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH';
};

// readyRes / modelsRes: { status, body }
function classifyProbe({ readyRes, modelsRes, error } = {}) {
  if (error) return { state: connectionRefused(error) ? 'stopped' : 'unrecognized' };
  if (readyRes?.status === 200 && readyRes.body?.status === 'ready') {
    const first = modelsRes?.body?.data?.[0];
    const out = { state: 'ready' };
    if (first?.id) out.servedModel = first.id;
    if (first?.max_model_len) out.contextWindow = first.max_model_len;
    return out;
  }
  if (readyRes?.status === 503 && readyRes.body?.status === 'unavailable') return { state: 'loading' };
  return { state: 'unrecognized' };
}

// Who may start or stop? A port that answers without our PM2 process is someone else's.
// portMatch: the owned process serves the probed port (a process on another port does not own this one).
function ownershipVerdict({ probeState, pm2, argsMatch, portMatch = true }) {
  const present = pm2 === 'online' || pm2 === 'stopped';
  const answering = probeState !== 'stopped';
  if ((present && !argsMatch) || (answering && (pm2 !== 'online' || !portMatch))) {
    return { state: 'external', canStart: false, canStop: false };
  }
  if (pm2 === 'online') return { state: probeState, canStart: probeState === 'stopped', canStop: true };
  return { state: probeState, canStart: true, canStop: false };
}

// ---------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------

const probeCache = new Map();
let describeCache = null;
const clearProbeCache = () => { probeCache.clear(); describeCache = null; };

// pm2Describe never rejects; 'unknown' results are not cached so a retry can recover.
async function describePm2() {
  if (describeCache && Date.now() - describeCache.at < PROBE_TTL_MS) return describeCache.value;
  const value = await deps.pm2.pm2Describe(SPLASH_PM2_NAME).catch(() => ({ status: 'unknown' }));
  if (value.status !== 'unknown') describeCache = { at: Date.now(), value };
  return value;
}

const getJson = async (url) => {
  const res = await deps.fetch(url, { signal: AbortSignal.timeout(1500) });
  // A non-JSON body is a valid "unrecognized" signal, not an error.
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
};

async function probeSplash(port) {
  const hit = probeCache.get(port);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.value;

  const base = `http://127.0.0.1:${port}`;
  const probed = await getJson(`${base}/ready`).then((readyRes) => ({ readyRes }), (error) => ({ error }));
  if (probed.readyRes?.status === 200 && probed.readyRes.body?.status === 'ready') {
    probed.modelsRes = await getJson(`${base}/v1/models`).catch(() => null);
  }
  const value = classifyProbe(probed);
  probeCache.set(port, { at: Date.now(), value });
  return value;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const settingsNow = () => ({ model: 'inkling2-mini', context: null, port: 8001, startWithServer: false, ...deps.getSettings() });

async function gather() {
  const settings = settingsNow();
  const supported = await supportsSplash();
  const version = installedVersion();
  const prepared = preparedModels(version);
  if (!supported || !version) return { settings, supported, version, prepared, pm2: { status: 'absent' }, probe: { state: 'stopped' }, argsMatch: false, portMatch: false };
  const pm2 = await describePm2();
  const probe = await probeSplash(settings.port);
  const argsMatch = isOurLaunch(pm2.args);
  return { settings, supported, version, prepared, pm2, probe, argsMatch, portMatch: portOf(pm2.args) === String(settings.port) };
}

const verdictOf = (g) => ownershipVerdict({ probeState: g.probe.state, pm2: g.pm2.status, argsMatch: g.argsMatch, portMatch: g.portMatch });

async function splashStatus() {
  const g = await gather();
  const verdict = verdictOf(g);
  let state = verdict.state;
  if (!g.supported) state = 'unsupported';
  else if (!g.version) state = 'not-installed';
  const caps = await deps.detect();
  return {
    supported: g.supported,
    installedVersion: g.version,
    preparedModels: g.prepared,
    pm2: g.pm2.status,
    owned: g.pm2.status === 'online' && g.argsMatch,
    state,
    servedModel: g.probe.servedModel || null,
    contextWindow: g.probe.contextWindow || null,
    recommendedContext: recommendedSplashContext(caps.totalMemoryGb),
    contextWindows: SPLASH_CONTEXT_WINDOWS,
    models: Object.entries(SPLASH_MODELS).map(([id, m]) => ({ id, label: m.label, license: m.license, note: m.note || null, downloadBytes: m.downloadBytes })),
    settings: g.settings,
  };
}

// For preset readiness: null means "not usable yet" (not installed / unsupported).
// An external Splash (not ours to start or stop) that answers ready is still usable for chat.
async function splashProbeForReadiness() {
  const g = await gather();
  if (!g.supported || !g.version) return null;
  const { state } = verdictOf(g);
  return { state: state === 'external' && g.probe.state === 'ready' ? 'ready' : state, models: g.prepared };
}

// ---------------------------------------------------------------------------
// Start / stop / uninstall
// ---------------------------------------------------------------------------

const portInUse = (port) => `Port ${port} is in use by another process`;
const NOT_OURS = 'A PM2 process named void-splash exists that void-server did not start; remove it with "pm2 delete void-splash"';
const PM2_UNKNOWN = 'Could not inspect PM2; try again';

const externalError = (g) => {
  if (g.pm2.status === 'unknown') return PM2_UNKNOWN;
  const hasForeignProc = (g.pm2.status === 'online' || g.pm2.status === 'stopped') && !g.argsMatch;
  if (hasForeignProc) return NOT_OURS;
  return portInUse(g.settings.port);
};

async function startSplash() {
  const g = await gather();
  if (!g.supported) return { success: false, error: 'Splash is not supported on this machine' };
  if (!g.version) return { success: false, error: 'Splash is not installed' };
  const { settings } = g;
  if (!g.prepared.includes(settings.model)) {
    return { success: false, error: `Model ${settings.model} is not prepared; run install first` };
  }
  if (g.pm2.status === 'unknown') return { success: false, error: PM2_UNKNOWN };
  if (verdictOf(g).state === 'external') return { success: false, error: externalError(g) };

  const caps = await deps.detect();
  const context = settings.context || recommendedSplashContext(caps.totalMemoryGb);
  const args = splashLaunchArgs(g.version, settings.model, context, settings.port);
  if (g.pm2.status === 'online' && JSON.stringify(g.pm2.args) === JSON.stringify(args)) return { success: true };

  await deps.pm2.pm2Start({ name: SPLASH_PM2_NAME, script: '/usr/bin/env', args, env: {} });
  clearProbeCache();
  console.log(`🚀 Splash started on port ${settings.port} (${settings.model})`);
  return { success: true };
}

async function stopSplash() {
  const g = await gather();
  if (g.pm2.status === 'unknown') return { success: false, error: PM2_UNKNOWN };
  if (g.pm2.status === 'absent' && g.probe.state === 'stopped') return { success: true };
  if (!verdictOf(g).canStop) {
    // A stopped PM2 entry of ours has nothing to stop but should be cleaned up.
    if (!(g.pm2.status === 'stopped' && g.argsMatch)) return { success: false, error: externalError(g) };
  }
  await deps.pm2.pm2Stop(SPLASH_PM2_NAME);
  clearProbeCache();
  console.log('🛑 Splash stopped');
  return { success: true };
}

// Not gated on the port's owner: only a void-splash PM2 app matters, and only when it is ours.
async function uninstallSplash() {
  clearProbeCache();
  const pm2 = await describePm2();
  if (pm2.status === 'unknown') return { success: false, error: PM2_UNKNOWN };
  if (pm2.status !== 'absent') {
    if (!isOurLaunch(pm2.args)) return { success: false, error: NOT_OURS };
    await deps.pm2.pm2Stop(SPLASH_PM2_NAME);
  }
  fs.rmSync(cacheDir(), { recursive: true, force: true });
  clearProbeCache();
  console.log('🗑️ Splash uninstalled');
  return { success: true };
}

// Fire-and-forget at boot; off by default.
async function autostartSplash() {
  const settings = settingsNow();
  if (settings.startWithServer !== true) return { skipped: 'disabled' };
  if (!(await supportsSplash())) return { skipped: 'unsupported' };
  if (!preparedModels().includes(settings.model)) return { skipped: 'model not prepared' };
  const result = await startSplash();
  console.log(`🚀 Splash autostart: ${result.success ? 'ok' : result.error}`);
  return result;
}

// ---------------------------------------------------------------------------
// Install job
// ---------------------------------------------------------------------------

const stepEnv = ({ proxies = false } = {}) => {
  const env = { HOME: homeDir(), PATH: CLEAN_PATH, HF_HOME: path.join(homeDir(), '.cache', 'huggingface'), HF_HUB_DISABLE_IMPLICIT_TOKEN: '1' };
  if (proxies) {
    const source = deps.procEnv();
    for (const key of PROXY_VARS) if (source[key] !== undefined) env[key] = source[key];
  }
  return env;
};

async function preflightDisk(modelId) {
  fs.mkdirSync(cacheDir(), { recursive: true });
  const stats = await deps.statfs(cacheDir());
  const free = Number(stats.bavail) * Number(stats.bsize);
  const needed = Math.ceil((SPLASH_ASSET_BYTES + SPLASH_MODELS[modelId].downloadBytes) * DISK_MARGIN);
  if (free < needed) {
    throw new Error(`Not enough disk space: need about ${(needed / GB).toFixed(1)} GB free, have ${(free / GB).toFixed(1)} GB`);
  }
}

async function downloadAsset(archive, { emit, signal }) {
  const partial = `${archive}.partial`;
  const res = await deps.fetch(SPLASH_ASSET_URL, { signal });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers?.get?.('content-length')) || 0;

  const hash = crypto.createHash('sha256');
  let seen = 0;
  let lastDecile = -1;
  const hasher = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      seen += chunk.length;
      const decile = total ? Math.floor((seen / total) * 10) : -1;
      if (decile > lastDecile) { lastDecile = decile; emit(`Downloading Splash: ${decile * 10}%`); }
      cb(null, chunk);
    },
  });

  await pipeline(Readable.from(res.body), hasher, fs.createWriteStream(partial), { signal })
    .catch((err) => { fs.rmSync(partial, { force: true }); throw err; });

  const digest = hash.digest('hex');
  if (digest !== deps.expectedSha256) {
    fs.rmSync(partial, { force: true });
    throw new Error(`Downloaded file failed SHA-256 verification (expected ${deps.expectedSha256}, got ${digest})`);
  }
  fs.renameSync(partial, archive);
  emit('Download verified (SHA-256 matches)');
}

const unsafeMember = (name) => name.startsWith('/') || name.split(/[\\/]/).includes('..');

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// Resolves a dangling link's target: the deepest existing ancestor is realpath'd (so a symlinked
// directory in the chain is followed) and the missing remainder is appended textually.
const resolveDangling = (dir, link) => {
  const target = path.resolve(fs.realpathSync(dir), fs.readlinkSync(link));
  let existing = target;
  const rest = [];
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync(existing), ...rest);
};

// Relative paths of symlinks under rootDir whose resolved target leaves rootDir.
function findEscapingLinks(rootDir) {
  const root = fs.realpathSync(rootDir);
  const escaping = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) { walk(full); continue; }
      if (!stat.isSymbolicLink()) continue;
      let resolved;
      // A dangling link has no realpath: resolve its target textually from its real directory instead.
      try { resolved = fs.realpathSync(full); } catch (err) {
        resolved = err.code === 'ENOENT' ? resolveDangling(dir, full) : null; // loops and other failures count as escaping
      }
      if (resolved === null || !inside(root, resolved)) escaping.push(path.relative(root, full));
    }
  };
  walk(root);
  return escaping;
}

async function extractAsset(archive, { emit, signal }) {
  const members = [];
  const listing = await deps.runStreaming('tar', ['-tzf', archive], { emit: (l) => members.push(l), signal, env: stepEnv() });
  if (listing.code !== 0) throw new Error('Could not read the Splash archive');
  const bad = members.find(unsafeMember);
  if (bad) throw new Error(`Refusing archive with unsafe path: ${bad}`);

  const staging = path.join(cacheDir(), `staging-${SPLASH_VERSION}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  const extracted = await deps.runStreaming('tar', ['-xzf', archive, '-C', staging], { emit, signal, env: stepEnv() });
  if (extracted.code !== 0) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error('Extracting the Splash archive failed');
  }
  if (findEscapingLinks(staging).length) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error('Splash archive contains a link outside the runtime');
  }

  // Some archives wrap everything in one top-level directory.
  const entries = fs.readdirSync(staging);
  const source = entries.length === 1 && fs.statSync(path.join(staging, entries[0])).isDirectory()
    && !fs.existsSync(path.join(staging, 'engine')) ? path.join(staging, entries[0]) : staging;
  fs.rmSync(runtimeDir(), { recursive: true, force: true });
  fs.renameSync(source, runtimeDir());
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  emit('Splash extracted');
}

// Maps models.py --json-progress frames to a progress line every 10% of `download` frames.
const makeProgressEmitter = (emit) => {
  let lastDecile = -1;
  return (line) => {
    let frame = null;
    try { frame = JSON.parse(line); } catch { /* not a JSON frame: pass through below */ }
    if (!frame || typeof frame !== 'object') return emit(line);
    if (frame.type !== 'download' && frame.event !== 'download') return emit(line);
    const done = frame.downloaded ?? frame.completed ?? frame.current;
    const total = frame.total ?? frame.total_bytes;
    const pct = frame.percent ?? (total ? (done / total) * 100 : null);
    if (!Number.isFinite(pct)) return undefined;
    const decile = Math.min(10, Math.floor(pct / 10));
    if (decile > lastDecile) { lastDecile = decile; emit(`Downloading model: ${decile * 10}%`); }
    return undefined;
  };
};

async function installSplash({ model, emit = () => {}, signal } = {}) {
  if (!Object.hasOwn(SPLASH_MODELS, model)) throw new Error(`"${model}" is not a supported Splash model`);
  if (!(await supportsSplash())) throw new Error('Splash is not supported on this machine');

  const alreadyInstalled = installedVersion() === SPLASH_VERSION;
  emit('Checking disk space');
  await preflightDisk(model);

  if (!alreadyInstalled) {
    const archive = path.join(cacheDir(), path.basename(SPLASH_ASSET_URL));
    emit('Downloading Splash');
    await downloadAsset(archive, { emit, signal });
    emit('Extracting Splash');
    await extractAsset(archive, { emit, signal });

    emit('Checking this device');
    const check = await deps.runStreaming(path.join(runtimeDir(), 'engine', 'splash'), ['device-check'],
      { emit, signal, cwd: runtimeDir(), env: stepEnv() });
    if (check.code !== 0) throw new Error('Splash device-check failed; this machine cannot run Splash');
    fs.writeFileSync(activeVersionFile(), SPLASH_VERSION);
  }

  const { repo, revision } = SPLASH_MODELS[model];
  fs.mkdirSync(homeDir(), { recursive: true });
  const python = path.join(runtimeDir(), 'python', 'bin', 'python3');
  if (!fs.existsSync(python)) throw new Error('Splash runtime is incomplete; reinstall');
  emit(`Preparing model ${SPLASH_MODELS[model].label}`);
  const prep = await deps.runStreaming(python,
    ['-E', 'install/models.py', '--model', repo, '--revision', revision, 'prepare', '--json-progress'],
    { emit: makeProgressEmitter(emit), signal, cwd: runtimeDir(), env: stepEnv({ proxies: true }) });
  if (prep.code !== 0) throw new Error('Model preparation failed');

  const prepared = new Set(preparedModels(SPLASH_VERSION));
  prepared.add(model);
  fs.writeFileSync(preparedFile(SPLASH_VERSION), JSON.stringify([...prepared]));
  clearProbeCache();
  emit('Splash is ready to start');
}

module.exports = {
  SPLASH_VERSION, SPLASH_ASSET_URL, SPLASH_ASSET_SHA256, SPLASH_MODELS, SPLASH_CONTEXT_WINDOWS, SPLASH_PM2_NAME,
  supportsSplash, recommendedSplashContext, splashLaunchArgs, classifyProbe, ownershipVerdict,
  probeSplash, splashStatus, splashProbeForReadiness, installSplash, startSplash, stopSplash, uninstallSplash,
  autostartSplash, findEscapingLinks, setSplashDeps, resetSplashDeps,
  splashSettings: settingsNow,
  saveSplashSettings: (patch) => deps.setSettings(patch),
};
