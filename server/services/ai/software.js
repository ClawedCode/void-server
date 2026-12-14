// Software inventory: detect installed/latest versions of harness CLIs, Ollama and the SuperCollider
// sandbox image, and install or update them. Requests only ever name a package id and an action; the commands
// come from the static catalog. Nothing here installs anything until installPackage is called.
const fs = require('fs');
const path = require('path');
const { execFile: nodeExecFile } = require('child_process');
const { PACKAGES, packageById } = require('./packages');
const { runStreaming, installerEnv } = require('./jobs');
const { createTtlCache } = require('../../lib/ttl-cache');
const { compareVersions } = require('../../lib/compare-versions');
const supercolliderImage = require('../../lib/audio-render/supercollider/docker');

const VERSION_TTL_MS = 60 * 1000;
const LATEST_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const PROBE_TIMEOUT_MS = 5000;
const ACTIONS = ['install', 'update'];

const execFileP = (file, args, opts = {}) => new Promise((resolve, reject) => {
  nodeExecFile(file, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true, ...opts }, (err, stdout, stderr) => {
    if (err) return reject(err);
    resolve({ stdout: String(stdout), stderr: String(stderr) });
  });
});

// Locate `command` on PATH without a shell; returns { path, real } (real is symlink-resolved) or null.
const defaultWhich = (command) => {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext);
      if (fs.existsSync(candidate)) {
        const real = fs.realpathSync(candidate);
        if (fs.statSync(real).isFile()) return { path: candidate, real };
      }
    }
  }
  return null;
};

const deps = {
  execFile: execFileP,
  fetch: (...a) => fetch(...a),
  which: defaultWhich,
  platform: () => process.platform,
  npmPrefix: null, // resolved lazily via `npm prefix -g`
};

const versionCache = createTtlCache();
const latestCache = createTtlCache();
let npmPrefixCache;

const resetSoftwareCache = () => {
  versionCache.clear();
  latestCache.clear();
  npmPrefixCache = undefined;
};

// Test seam: override any of execFile, fetch, which, platform, npmPrefix.
const setSoftwareDeps = (overrides = {}) => Object.assign(deps, overrides);

const invalidatePackage = (id) => {
  versionCache.delete(id);
  latestCache.delete(id);
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const BASH_INSTALL = (url) => ({ command: 'bash', args: ['-c', `curl -fsSL ${url} | bash`] });

// -> { command, args } | null. Pure: depends only on the catalog row, the action and the platform.
function installCommand(pkg, action, platform = process.platform) {
  if (!pkg || !ACTIONS.includes(action)) return null;
  const { install } = pkg;
  if (install.platforms && !install.platforms.includes(platform)) return null;

  if (action === 'update' && pkg.selfUpdate) return { command: pkg.command, args: [...pkg.selfUpdate] };

  if (install.kind === 'docker-image') return { command: 'docker', args: supercolliderImage.buildArgs({ update: action === 'update' }) };
  if (install.kind === 'npm') return { command: 'npm', args: ['install', '-g', `${install.package}@latest`] };
  if (install.kind === 'brew') return { command: 'brew', args: [action === 'update' ? 'upgrade' : 'install', install.formula] };
  if (install.kind === 'script') {
    if (action !== 'install' || platform === 'win32') return null;
    return BASH_INSTALL(install.url);
  }
  return null;
}

const parseVersion = (text) => String(text || '').match(/\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?/)?.[0] || null;

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

async function getNpmPrefix() {
  if (deps.npmPrefix !== null && deps.npmPrefix !== undefined) return deps.npmPrefix;
  if (npmPrefixCache === undefined) {
    npmPrefixCache = await deps.execFile('npm', ['prefix', '-g'], { env: installerEnv() })
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);
  }
  return npmPrefixCache;
}

async function channelFor(pkg, realPath) {
  if (realPath.includes('/Cellar/') || realPath.includes('/Caskroom/')) return 'brew';
  if (realPath.includes('/node_modules/')) return 'npm';
  const prefix = await getNpmPrefix();
  if (prefix && prefix !== '/' && realPath.startsWith(`${prefix}/`)) return 'npm';
  return pkg.install.kind === 'script' ? 'script' : 'unknown';
}

// The sandbox image: installed when Docker has it; outdated when it was built from other files
async function detectImage() {
  const image = await supercolliderImage.inspectImage(deps.execFile);
  return {
    installed: image.present, version: image.version, installChannel: image.present ? 'docker' : null,
    outdated: image.present && !image.current, docker: image.docker,
  };
}

async function detectLocal(pkg) {
  if (pkg.install.kind === 'docker-image') return detectImage();
  for (const command of [pkg.command, ...(pkg.aliases || [])]) {
    const found = deps.which(command);
    if (!found) continue;
    const { path: candidate, real: realPath } = found;
    const version = await deps.execFile(candidate, pkg.versionArgs, { env: installerEnv() })
      .then((r) => parseVersion(`${r.stdout}\n${r.stderr}`))
      .catch(() => null);
    return { installed: true, version, installChannel: await channelFor(pkg, realPath) };
  }
  return { installed: false, version: null, installChannel: null };
}

async function fetchLatest(pkg) {
  const { install } = pkg;
  if (install.kind === 'npm') {
    const res = await deps.fetch(`https://registry.npmjs.org/${install.package}/latest`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }).catch(() => null);
    if (!res?.ok) return null;
    const body = await res.json().catch(() => null);
    return typeof body?.version === 'string' ? body.version : null;
  }
  if (install.kind === 'brew') {
    const out = await deps.execFile('brew', ['info', '--json=v2', install.formula], { env: installerEnv() }).catch(() => null);
    const info = out && (() => { try { return JSON.parse(out.stdout); } catch { return null; } })();
    const entry = info?.formulae?.[0] || info?.casks?.[0];
    return entry?.versions?.stable || entry?.version || null;
  }
  return null;
}

// -> { installed, version, installChannel, latest, updatable, installable, blockedReason }
// `latest` is only looked up when asked for (explicit page view), never at boot or for readiness.
async function packageStatus(id, { latest = false } = {}) {
  const pkg = packageById(id);
  if (!pkg) return null;
  const platform = deps.platform();
  const local = await versionCache.getOrSet(id, VERSION_TTL_MS, () => detectLocal(pkg));
  // A failed lookup (null) is not kept, so the next request retries it.
  const latestVersion = latest ? await latestCache.getOrSet(id, (v) => (v === null ? 0 : LATEST_TTL_MS), () => fetchLatest(pkg)) : null;

  if (pkg.install.kind === 'docker-image') {
    const { docker, ...image } = local;
    const blockedReason = image.installed ? null
      : docker === 'missing' ? 'Needs Docker: install Docker first'
        : docker === 'down' ? 'Docker is not running: start Docker and reload'
          : null;
    return { ...image, latest: null, updatable: image.installed && docker === 'up', installable: !image.installed && docker === 'up', blockedReason };
  }
  const installable = !local.installed && installCommand(pkg, 'install', platform) !== null;
  const updatable = local.installed && installCommand(pkg, 'update', platform) !== null;
  const blockedReason = !local.installed && !installable
    ? `Not available on ${platform}${pkg.install.kind === 'brew' ? ' (install via docker compose or the vendor site)' : ''}`
    : null;
  return { ...local, latest: latestVersion, updatable, installable, blockedReason };
}

function stateFor(status) {
  if (!status.installed) return status.installable ? 'missing' : 'unsupported';
  // A locally built image has no published latest version: it is current unless built from older files
  if (status.outdated !== undefined) return status.outdated ? 'update' : 'current';
  if (!status.latest || !status.version) return 'unknown';
  const cmp = compareVersions(status.latest, status.version);
  if (cmp === null) return 'unknown';
  return cmp > 0 ? 'update' : 'current';
}

async function listSoftware() {
  return Promise.all(PACKAGES.map(async (pkg) => {
    const status = await packageStatus(pkg.id, { latest: true });
    return {
      id: pkg.id, label: pkg.label, note: pkg.note || null,
      state: stateFor(status), ...status,
    };
  }));
}

// ---------------------------------------------------------------------------
// Install / update
// ---------------------------------------------------------------------------

async function installPackage(id, action, emit, signal, { run = runStreaming } = {}) {
  const pkg = packageById(id);
  if (!pkg) throw new Error(`Unknown package: ${id}`);
  const cmd = installCommand(pkg, action, deps.platform());
  if (!cmd) throw new Error(`${pkg.label}: ${action} is not available on this platform`);
  emit(`$ ${cmd.command} ${cmd.args.join(' ')}`);
  const { code } = await run(cmd.command, cmd.args, { emit, signal, env: installerEnv() });
  invalidatePackage(id);
  if (code !== 0) throw new Error(`${pkg.label} ${action} exited with code ${code}`);
}

module.exports = {
  ACTIONS, installCommand, packageStatus, listSoftware, installPackage, compareVersions, parseVersion,
  resetSoftwareCache, setSoftwareDeps, defaultWhich,
};
