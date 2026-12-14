const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { packageById } = require('./packages');
const {
  installCommand, packageStatus, listSoftware, installPackage, compareVersions, resetSoftwareCache, setSoftwareDeps,
} = require('./software');

const calls = [];
const paths = {
  claude: '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
  agy: '/home/me/.local/bin/agy',
  codex: '/opt/homebrew/Cellar/codex/0.9.0/bin/codex',
  ollama: '/opt/homebrew/Cellar/ollama/0.5.1/bin/ollama',
};
const versions = { claude: '2.0.0 (Claude Code)', agy: 'agy 1.2.3', codex: 'codex-cli 0.9.0', ollama: 'ollama version is 0.5.1' };

const fakeFetch = (version) => async (url, opts) => {
  calls.push(['fetch', url, !!opts.signal]);
  return { ok: true, json: async () => ({ version }) };
};

beforeEach(() => {
  calls.length = 0;
  resetSoftwareCache();
  setSoftwareDeps({
    platform: () => 'darwin',
    npmPrefix: '/usr/local',
    which: (c) => (paths[c] ? { path: paths[c], real: paths[c] } : null),
    execFile: async (file, args) => {
      calls.push(['exec', file, args]);
      if (file === 'brew') return { stdout: JSON.stringify({ formulae: [{ versions: { stable: '0.6.0' } }] }), stderr: '' };
      const key = Object.keys(paths).find((k) => paths[k] === file);
      return { stdout: versions[key], stderr: '' };
    },
    fetch: fakeFetch('2.1.0'),
  });
});

test('installCommand: antigravity script on darwin, null on win32', () => {
  const agy = packageById('antigravity');
  assert.deepEqual(installCommand(agy, 'install', 'darwin'), {
    command: 'bash', args: ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
  });
  assert.equal(installCommand(agy, 'install', 'win32'), null);
});

test('installCommand: claude update uses self-update; ollama install is darwin-only', () => {
  assert.deepEqual(installCommand(packageById('claude'), 'update', 'linux'), { command: 'claude', args: ['update'] });
  assert.deepEqual(installCommand(packageById('claude'), 'install', 'linux'),
    { command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code@latest'] });
  assert.equal(installCommand(packageById('ollama'), 'install', 'linux'), null);
  assert.deepEqual(installCommand(packageById('ollama'), 'install', 'darwin'), { command: 'brew', args: ['install', 'ollama'] });
  assert.equal(installCommand(packageById('claude'), 'bogus', 'darwin'), null);
});

test('compareVersions is numeric and dotted', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('2.0', '2.0.0'), 0);
  assert.equal(compareVersions('0.9.0', 'v1.0.0'), -1);
  assert.equal(compareVersions('abc', '1.0.0'), null);
});

test('packageStatus: channels from the real path, no absolute paths returned', async () => {
  const claude = await packageStatus('claude');
  assert.deepEqual({ i: claude.installed, v: claude.version, c: claude.installChannel }, { i: true, v: '2.0.0', c: 'npm' });
  assert.equal((await packageStatus('codex')).installChannel, 'brew');
  assert.equal((await packageStatus('antigravity')).installChannel, 'script');
  assert.doesNotMatch(JSON.stringify(await packageStatus('claude')), /\/usr\/local|\/home\/|\/Users\b/);
});

test('packageStatus: aliases are tried and missing is reported', async () => {
  setSoftwareDeps({ which: (c) => (c === 'antigravity' ? { path: paths.agy, real: paths.agy } : null) });
  assert.equal((await packageStatus('antigravity')).installed, true);
  setSoftwareDeps({ which: () => null });
  resetSoftwareCache();
  const s = await packageStatus('codex');
  assert.deepEqual({ i: s.installed, inst: s.installable }, { i: false, inst: true });
});

test('latest only fetched on request; version cached 60s; latest cached', async () => {
  await packageStatus('claude');
  assert.equal(calls.some((c) => c[0] === 'fetch'), false);
  const s = await packageStatus('claude', { latest: true });
  assert.equal(s.latest, '2.1.0');
  await packageStatus('claude', { latest: true });
  assert.equal(calls.filter((c) => c[0] === 'fetch').length, 1);
  assert.equal(calls.filter((c) => c[0] === 'exec' && c[1] === paths.claude).length, 1);
  assert.deepEqual(calls.find((c) => c[0] === 'fetch'), ['fetch', 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest', true]);
});

test('concurrent status requests share one detection and one latest lookup', async () => {
  await Promise.all([packageStatus('claude', { latest: true }), packageStatus('claude', { latest: true })]);
  assert.equal(calls.filter((c) => c[0] === 'exec' && c[1] === paths.claude).length, 1);
  assert.equal(calls.filter((c) => c[0] === 'fetch').length, 1);
});

test('brew latest via brew info; script installs have null latest', async () => {
  assert.equal((await packageStatus('ollama', { latest: true })).latest, '0.6.0');
  assert.deepEqual(calls.find((c) => c[1] === 'brew')[2], ['info', '--json=v2', 'ollama']);
  assert.equal((await packageStatus('antigravity', { latest: true })).latest, null);
});

test('listSoftware states', async () => {
  setSoftwareDeps({ which: (c) => (c === 'codex' || !paths[c] ? null : { path: paths[c], real: paths[c] }), platform: () => 'darwin' });
  const rows = Object.fromEntries((await listSoftware()).map((r) => [r.id, r.state]));
  assert.deepEqual(rows, { claude: 'update', antigravity: 'unknown', codex: 'missing', opencode: 'missing', ollama: 'update' });

  resetSoftwareCache();
  setSoftwareDeps({ which: () => null, platform: () => 'linux' });
  const linux = Object.fromEntries((await listSoftware()).map((r) => [r.id, r.state]));
  assert.equal(linux.ollama, 'unsupported');
  assert.equal(linux.claude, 'missing');
});

test('installPackage runs the catalog command, invalidates cache, and rejects on failure', async () => {
  await packageStatus('claude');
  const ran = [];
  const run = async (command, args, opts) => { ran.push([command, args, Object.keys(opts.env).includes('PATH')]); return { code: 0 }; };
  await installPackage('claude', 'update', () => {}, undefined, { run });
  assert.deepEqual(ran[0], ['claude', ['update'], true]);
  calls.length = 0;
  await packageStatus('claude');
  assert.equal(calls.some((c) => c[0] === 'exec'), true, 'cache was invalidated');

  await assert.rejects(installPackage('codex', 'install', () => {}, undefined, { run: async () => ({ code: 2 }) }), /code 2/);
  await assert.rejects(installPackage('nope', 'install', () => {}, undefined, { run }), /Unknown package/);
});

test('a failed latest lookup is not cached; the next one succeeds within the window', async () => {
  let n = 0;
  setSoftwareDeps({ fetch: async () => { n += 1; if (n === 1) throw new Error('offline'); return { ok: true, json: async () => ({ version: '2.5.0' }) }; } });
  assert.equal((await packageStatus('claude', { latest: true })).latest, null);
  assert.equal((await packageStatus('claude', { latest: true })).latest, '2.5.0');
});

test('--version probes the PATH candidate while the channel uses the real path', async () => {
  setSoftwareDeps({ which: () => ({ path: '/usr/local/bin/codex', real: '/opt/homebrew/Cellar/codex/0.9.0/bin/codex' }) });
  const s = await packageStatus('codex');
  assert.equal(s.installChannel, 'brew');
  assert.equal(calls.find((c) => c[0] === 'exec')[1], '/usr/local/bin/codex');
});
