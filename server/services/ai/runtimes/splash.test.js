const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const splash = require('./splash');
const pm2Control = require('./pm2-control');

const {
  supportsSplash, recommendedSplashContext, splashLaunchArgs, classifyProbe, ownershipVerdict,
  SPLASH_ASSET_SHA256, SPLASH_ASSET_URL,
} = splash;

test('supportsSplash gates on darwin arm64, macOS 26.4+, and M3 or newer', async () => {
  assert.equal(await supportsSplash({ platform: 'darwin', arch: 'arm64', macVersion: '26.4', cpuModel: 'Apple M3' }), true);
  assert.equal(await supportsSplash({ platform: 'darwin', arch: 'arm64', macVersion: '26.3', cpuModel: 'Apple M3' }), false);
  assert.equal(await supportsSplash({ platform: 'darwin', arch: 'arm64', macVersion: '27.0', cpuModel: 'Apple M4 Pro' }), true);
  assert.equal(await supportsSplash({ platform: 'darwin', arch: 'arm64', macVersion: '26.4', cpuModel: 'Apple M2 Max' }), false);
  assert.equal(await supportsSplash({ platform: 'linux', arch: 'x64', macVersion: null, cpuModel: 'Intel' }), false);
});

test('recommendedSplashContext follows RAM', () => {
  assert.equal(recommendedSplashContext(48), 262144);
  assert.equal(recommendedSplashContext(32), 65536);
  assert.equal(recommendedSplashContext(64), 524288);
  assert.equal(recommendedSplashContext(128), 1000000);
});

test('splashLaunchArgs pins revision, loopback host and offline', () => {
  const args = splashLaunchArgs('1.7.8', 'inkling2-mini', 65536, 8001);
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at('--revision'), '8078d149286eec7193795413b9e0643da6d11fa1');
  assert.equal(at('--host'), '127.0.0.1');
  assert.equal(at('--port'), '8001');
  assert.equal(at('--max-context'), '65536');
  assert.ok(args.includes('--offline'));
  assert.equal(args[0], '-i');
  assert.ok(args.includes('HF_HUB_DISABLE_IMPLICIT_TOKEN=1'));
  assert.throws(() => splashLaunchArgs('1.7.8', 'llama3', 65536, 8001), /supported Splash model/);
});

test('classifyProbe maps responses to states', () => {
  assert.deepEqual(classifyProbe({
    readyRes: { status: 200, body: { status: 'ready' } },
    modelsRes: { status: 200, body: { data: [{ id: 'inkling2-mini', max_model_len: 65536 }] } },
  }), { state: 'ready', servedModel: 'inkling2-mini', contextWindow: 65536 });
  assert.equal(classifyProbe({ readyRes: { status: 503, body: { status: 'unavailable' } } }).state, 'loading');
  assert.equal(classifyProbe({ error: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }).state, 'stopped');
  assert.equal(classifyProbe({ error: Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }) }).state, 'stopped');
  assert.equal(classifyProbe({ error: new Error('timeout') }).state, 'unrecognized');
  assert.equal(classifyProbe({ readyRes: { status: 404, body: null } }).state, 'unrecognized');
});

test('ownershipVerdict treats an unowned answering port as external', () => {
  assert.deepEqual(ownershipVerdict({ probeState: 'ready', pm2: 'absent' }), { state: 'external', canStart: false, canStop: false });
  assert.equal(ownershipVerdict({ probeState: 'ready', pm2: 'online', argsMatch: false }).state, 'external');
  const owned = ownershipVerdict({ probeState: 'ready', pm2: 'online', argsMatch: true });
  assert.equal(owned.state, 'ready');
  assert.equal(owned.canStop, true);
  assert.equal(ownershipVerdict({ probeState: 'stopped', pm2: 'absent' }).canStart, true);
});

// ---- pm2-control (fake pm2 module) -------------------------------------------------------

const fakePm2 = (procs = []) => {
  const calls = [];
  const api = {
    calls,
    connect: (cb) => { calls.push('connect'); cb(null); },
    disconnect: () => calls.push('disconnect'),
    describe: (name, cb) => cb(null, procs.filter((p) => p.name === name)),
    delete: (name, cb) => { calls.push(`delete:${name}`); cb(null); },
    start: (opts, cb) => { calls.push(['start', opts]); cb(null); },
  };
  return api;
};

test('pm2Describe never connects when the daemon socket is missing', async () => {
  const fake = fakePm2();
  pm2Control.setPm2ForTests(fake, { daemonUp: () => false });
  assert.deepEqual(await pm2Control.pm2Describe('void-splash'), { status: 'absent' });
  await pm2Control.pm2Stop('void-splash');
  assert.deepEqual(fake.calls, []);
});

test('socketAccepts is false for a missing or stale socket file and true for a live one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sock-'));
  const sock = path.join(dir, 'rpc.sock');
  assert.equal(await pm2Control.socketAccepts(sock), false);
  fs.writeFileSync(sock, '');
  assert.equal(await pm2Control.socketAccepts(sock), false);
  fs.rmSync(sock);
  const server = require('node:net').createServer();
  await new Promise((r) => server.listen(sock, r));
  assert.equal(await pm2Control.socketAccepts(sock), true);
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pm2Describe degrades to unknown when pm2 fails', async () => {
  const fake = fakePm2();
  fake.connect = (cb) => cb(new Error('no daemon'));
  pm2Control.setPm2ForTests(fake, { daemonUp: async () => true });
  assert.deepEqual(await pm2Control.pm2Describe('void-splash'), { status: 'unknown' });
});

test('pm2Start connects, replaces, and starts with interpreter none + autorestart', async () => {
  const fake = fakePm2([{ name: 'void-splash', pid: 1, pm2_env: { status: 'online', args: ['a'] } }]);
  pm2Control.setPm2ForTests(fake, { daemonUp: () => true });
  const described = await pm2Control.pm2Describe('void-splash');
  assert.deepEqual(described, { status: 'online', args: ['a'], pid: 1 });
  await pm2Control.pm2Start({ name: 'void-splash', script: '/usr/bin/env', args: ['x'], env: {} });
  const start = fake.calls.find((c) => Array.isArray(c))[1];
  assert.equal(start.interpreter, 'none');
  assert.equal(start.autorestart, true);
  assert.ok(fake.calls.includes('delete:void-splash'));
  assert.equal(fake.calls.at(-1), 'disconnect');
});

// ---- install / start / stop with fakes ----------------------------------------------------

let dataDir;
let settings;
let pm2Calls;
let pm2State;
let probeResult;

const mac = { platform: 'darwin', arch: 'arm64', macosVersion: '26.4', chip: 'Apple M4 Pro', totalMemoryGb: 48 };
const GBN = 1024 ** 3;

const bodyOf = (buf, chunk = 4) => Readable.toWeb(Readable.from(
  Array.from({ length: Math.ceil(buf.length / chunk) }, (_, i) => buf.subarray(i * chunk, (i + 1) * chunk))));

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const baseDeps = (over = {}) => ({
  dataDir,
  detect: async () => mac,
  getSettings: () => settings,
  setSettings: (p) => Object.assign(settings, p),
  statfs: async () => ({ bavail: 1000 * GBN / 4096, bsize: 4096 }),
  procEnv: () => ({ HTTPS_PROXY: 'http://proxy', SECRET_TOKEN: 'nope' }),
  fetch: async (url) => {
    if (String(url).includes('127.0.0.1')) return probeResult(url);
    throw new Error(`unexpected fetch ${url}`);
  },
  pm2: {
    pm2Describe: async () => pm2State,
    pm2Start: async (o) => { pm2Calls.push(['start', o]); },
    pm2Stop: async () => { pm2Calls.push(['stop']); },
  },
  ...over,
});

const installedFixture = (prepared = ['inkling2-mini']) => {
  const cache = path.join(dataDir, 'cache', 'runtimes', 'splash');
  const rt = path.join(cache, 'runtime-1.7.8');
  fs.mkdirSync(rt, { recursive: true });
  fs.writeFileSync(path.join(cache, 'active-version'), '1.7.8');
  fs.writeFileSync(path.join(rt, 'prepared-models.json'), JSON.stringify(prepared));
  fs.mkdirSync(path.join(rt, 'python', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'python', 'bin', 'python3'), '');
};

const ourArgs = (port = 8001, version = '1.7.8') => splashLaunchArgs(version, 'inkling2-mini', 65536, port);

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splash-test-'));
  settings = { model: 'inkling2-mini', context: null, port: 8001, startWithServer: false };
  pm2Calls = [];
  pm2State = { status: 'absent' };
  probeResult = () => { throw Object.assign(new Error('refused'), { cause: { code: 'ECONNREFUSED' } }); };
  splash.setSplashDeps(baseDeps());
});

afterEach(() => {
  splash.resetSplashDeps();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('splashStatus: not-installed, then stopped, never exposes absolute paths', async () => {
  let status = await splash.splashStatus();
  assert.equal(status.state, 'not-installed');
  assert.equal(status.installedVersion, null);
  assert.deepEqual(status.contextWindows, splash.SPLASH_CONTEXT_WINDOWS);
  assert.equal(status.models.find((m) => m.id === 'qwen4-35b-a3b').note, 'Its draft model card states no license.');
  assert.equal(status.models.find((m) => m.id === 'inkling2-mini').note, null);
  assert.deepEqual(status.models.map((m) => m.id), Object.keys(splash.SPLASH_MODELS));
  installedFixture();
  status = await splash.splashStatus();
  assert.equal(status.state, 'stopped');
  assert.deepEqual(status.preparedModels, ['inkling2-mini']);
  assert.equal(status.pm2, 'absent');
  assert.equal(status.owned, false);
  assert.equal(JSON.stringify(status).includes(dataDir), false);
});

test('start refuses when the port is taken by an unowned process', async () => {
  installedFixture();
  probeResult = () => ({ status: 200, json: async () => ({ status: 'ready' }) });
  const status = await splash.splashStatus();
  assert.equal(status.state, 'external');
  assert.deepEqual(await splash.startSplash(), { success: false, error: 'Port 8001 is in use by another process' });
  assert.deepEqual(await splash.stopSplash(), { success: false, error: 'Port 8001 is in use by another process' });
  assert.deepEqual(pm2Calls, []);
});

test('start refuses when the model is not prepared; otherwise starts via /usr/bin/env', async () => {
  installedFixture([]);
  assert.match((await splash.startSplash()).error, /not prepared/);
  installedFixture(['inkling2-mini']);
  assert.deepEqual(await splash.startSplash(), { success: true });
  const [, opts] = pm2Calls[0];
  assert.equal(opts.name, 'void-splash');
  assert.equal(opts.script, '/usr/bin/env');
  assert.equal(opts.args[opts.args.indexOf('--max-context') + 1], '262144');
  assert.equal(opts.args[opts.args.indexOf('--host') + 1], '127.0.0.1');
});

test('stop works for an owned process', async () => {
  installedFixture();
  pm2State = { status: 'online', args: splashLaunchArgs('1.7.8', 'inkling2-mini', 65536, 8001) };
  probeResult = () => ({ status: 200, json: async () => ({ status: 'ready' }) });
  assert.equal((await splash.splashStatus()).owned, true);
  assert.deepEqual(await splash.stopSplash(), { success: true });
  assert.deepEqual(pm2Calls, [['stop']]);
});

test('a void-splash process with foreign args is external', async () => {
  installedFixture();
  pm2State = { status: 'online', args: ['-i', 'something', 'else'] };
  const status = await splash.splashStatus();
  assert.equal(status.state, 'external');
  assert.equal((await splash.stopSplash()).success, false);
});

test('autostart only fires when enabled, supported and prepared', async () => {
  installedFixture();
  assert.deepEqual(await splash.autostartSplash(), { skipped: 'disabled' });
  settings.startWithServer = true;
  assert.deepEqual(await splash.autostartSplash(), { success: true });
  assert.equal(pm2Calls.length, 1);

  pm2Calls.length = 0;
  installedFixture([]);
  assert.deepEqual(await splash.autostartSplash(), { skipped: 'model not prepared' });
  splash.setSplashDeps({ detect: async () => ({ ...mac, chip: 'Apple M1' }) });
  assert.deepEqual(await splash.autostartSplash(), { skipped: 'unsupported' });
  assert.deepEqual(pm2Calls, []);
});

// ---- install job ---------------------------------------------------------------------------

test('install: disk preflight fails before any download', async () => {
  let fetched = false;
  splash.setSplashDeps(baseDeps({
    statfs: async () => ({ bavail: 10 * GBN / 4096, bsize: 4096 }),
    fetch: async () => { fetched = true; throw new Error('should not fetch'); },
  }));
  await assert.rejects(splash.installSplash({ model: 'inkling2-mini' }), /Not enough disk space/);
  assert.equal(fetched, false);
});

test('install: unlisted model is refused', async () => {
  await assert.rejects(splash.installSplash({ model: 'llama3' }), /supported Splash model/);
});

test('install: SHA-256 mismatch deletes the partial and fails clearly', async () => {
  const data = Buffer.from('not the real release');
  assert.notEqual(sha(data), SPLASH_ASSET_SHA256);
  const urls = [];
  splash.setSplashDeps(baseDeps({
    fetch: async (url) => { urls.push(url); return { ok: true, status: 200, headers: new Map([['content-length', String(data.length)]]), body: bodyOf(data) }; },
    runStreaming: async () => { throw new Error('must not extract'); },
  }));
  const lines = [];
  await assert.rejects(splash.installSplash({ model: 'inkling2-mini', emit: (l) => lines.push(l) }), /SHA-256/);
  assert.deepEqual(urls, [SPLASH_ASSET_URL]);
  const cache = path.join(dataDir, 'cache', 'runtimes', 'splash');
  assert.deepEqual(fs.readdirSync(cache).filter((f) => f.includes('.tar.gz')), []);
  assert.ok(lines.some((l) => /Downloading Splash: 100%/.test(l)));
});

test('install: abort deletes the partial', async () => {
  const controller = new AbortController();
  const slow = Readable.toWeb(Readable.from((async function* gen() {
    yield Buffer.from('abc');
    controller.abort();
    await new Promise((r) => setTimeout(r, 20));
    yield Buffer.from('def');
  }())));
  splash.setSplashDeps(baseDeps({
    fetch: async () => ({ ok: true, status: 200, headers: new Map(), body: slow }),
  }));
  await assert.rejects(splash.installSplash({ model: 'inkling2-mini', signal: controller.signal }));
  const cache = path.join(dataDir, 'cache', 'runtimes', 'splash');
  assert.deepEqual(fs.readdirSync(cache).filter((f) => f.includes('.tar.gz')), []);
});

test('install on an installed runtime prepares the model with a clean env and 10% progress', async () => {
  installedFixture([]);
  const calls = [];
  const out = [];
  splash.setSplashDeps(baseDeps({
    runStreaming: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      for (const pct of [3, 12, 18, 55, 100]) opts.emit(JSON.stringify({ type: 'download', percent: pct }));
      opts.emit('plain line');
      return { code: 0 };
    },
  }));
  await splash.installSplash({ model: 'inkling2-mini', emit: (l) => out.push(l) });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].cmd.endsWith(path.join('runtime-1.7.8', 'python', 'bin', 'python3')));
  assert.deepEqual(calls[0].args.slice(0, 2), ['-E', 'install/models.py']);
  assert.ok(calls[0].args.includes('8078d149286eec7193795413b9e0643da6d11fa1'));
  assert.ok(calls[0].opts.cwd.endsWith('runtime-1.7.8'));
  assert.equal(calls[0].opts.env.HTTPS_PROXY, 'http://proxy');
  assert.equal(calls[0].opts.env.SECRET_TOKEN, undefined);
  assert.equal(calls[0].opts.env.HF_HUB_DISABLE_IMPLICIT_TOKEN, '1');
  const progress = out.filter((l) => l.startsWith('Downloading model'));
  assert.deepEqual(progress, ['Downloading model: 0%', 'Downloading model: 10%', 'Downloading model: 50%', 'Downloading model: 100%']);
  assert.ok(out.includes('plain line'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'cache/runtimes/splash/runtime-1.7.8/prepared-models.json'), 'utf8')), ['inkling2-mini']);
});

test('install: a failed model prepare does not record the model', async () => {
  installedFixture([]);
  splash.setSplashDeps(baseDeps({ runStreaming: async () => ({ code: 1 }) }));
  await assert.rejects(splash.installSplash({ model: 'inkling2-mini' }), /Model preparation failed/);
  assert.deepEqual((await splash.splashStatus()).preparedModels, []);
});

// ---- full install path (digest matched via injected expected hash; no network) -----------------

const fullInstallDeps = (members, calls, verboseMembers) => {
  const data = Buffer.from('fake release bytes');
  return baseDeps({
    expectedSha256: sha(data),
    fetch: async () => ({ ok: true, status: 200, headers: new Map(), body: bodyOf(data) }),
    runStreaming: async (cmd, args, opts) => {
      calls.push({ cmd, args });
      if (cmd === 'tar' && args[0] === '-tzf') members.forEach((m) => opts.emit(m));
      if (cmd === 'tar' && args[0] === '-tvzf') (verboseMembers || []).forEach((m) => opts.emit(m));
      if (cmd === 'tar' && args[0] === '-xzf') {
        fs.mkdirSync(path.join(args[3], 'engine'), { recursive: true });
        fs.writeFileSync(path.join(args[3], 'engine', 'splash'), '');
        fs.mkdirSync(path.join(args[3], 'python', 'bin'), { recursive: true });
        fs.writeFileSync(path.join(args[3], 'python', 'bin', 'python3'), '');
      }
      return { code: 0 };
    },
  });
};

test('install: verified download is extracted via staging, device-checked, and the model prepared', async () => {
  const calls = [];
  splash.setSplashDeps(fullInstallDeps(['engine/', 'engine/splash'], calls));
  await splash.installSplash({ model: 'inkling2-mini' });
  assert.deepEqual(calls.map((c) => c.cmd.split('/').pop()), ['tar', 'tar', 'splash', 'python3']);
  assert.deepEqual(calls[2].args, ['device-check']);
  const cache = path.join(dataDir, 'cache', 'runtimes', 'splash');
  assert.ok(fs.existsSync(path.join(cache, 'runtime-1.7.8', 'engine', 'splash')));
  assert.equal(fs.readFileSync(path.join(cache, 'active-version'), 'utf8'), '1.7.8');
  assert.equal(fs.existsSync(path.join(cache, 'staging-1.7.8')), false);
  assert.equal((await splash.splashStatus()).installedVersion, '1.7.8');
});

test('install: archives with absolute or .. members are rejected before extraction', async () => {
  for (const bad of ['/etc/passwd', 'engine/../../evil']) {
    const calls = [];
    splash.setSplashDeps(fullInstallDeps(['engine/splash', bad], calls));
    await assert.rejects(splash.installSplash({ model: 'inkling2-mini' }), /unsafe path/);
    assert.deepEqual(calls.map((c) => c.args[0]), ['-tzf']);
  }
});

test('install: an archive whose extraction contains an escaping link is rejected and staging removed', async () => {
  const calls = [];
  const deps = fullInstallDeps(['engine/splash'], calls);
  const inner = deps.runStreaming;
  splash.setSplashDeps({ ...deps, runStreaming: async (cmd, args, opts) => {
    const r = await inner(cmd, args, opts);
    if (cmd === 'tar' && args[0] === '-xzf') fs.symlinkSync('/etc', path.join(args[3], 'evil'));
    return r;
  } });
  await assert.rejects(splash.installSplash({ model: 'inkling2-mini' }), /link outside the runtime/);
  assert.equal(fs.existsSync(path.join(dataDir, 'cache/runtimes/splash/staging-1.7.8')), false);
  assert.deepEqual(calls.map((c) => c.args[0]), ['-tzf', '-xzf']);
});

test('findEscapingLinks allows in-tree links and catches outward, chained and dangling ones', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'links-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  fs.mkdirSync(path.join(root, 'lib'));
  fs.writeFileSync(path.join(root, 'y'), '');
  fs.symlinkSync('../y', path.join(root, 'lib', 'x'));            // in-tree, uses ..
  fs.symlinkSync('missing', path.join(root, 'lib', 'dangling-in')); // dangling but inside
  assert.deepEqual(splash.findEscapingLinks(root), []);

  fs.symlinkSync('/etc', path.join(root, 'abs'));
  fs.symlinkSync(outside, path.join(root, 'dir'));
  fs.symlinkSync('dir/secret', path.join(root, 'chained'));       // escapes through a symlinked directory
  fs.symlinkSync('../../nowhere', path.join(root, 'lib', 'dangling-out'));
  assert.deepEqual(splash.findEscapingLinks(root).sort(), ['abs', 'chained', 'dir', path.join('lib', 'dangling-out')].sort());
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test('a process with -i and a stray prefixed arg is not ours', async () => {
  installedFixture();
  const rt = path.join(dataDir, 'cache/runtimes/splash/runtime-1.7.8');
  pm2State = { status: 'online', args: ['-i', path.join(rt, 'stray')] };
  assert.equal((await splash.splashStatus()).owned, false);
  assert.equal((await splash.splashStatus()).state, 'external');
  splash.setSplashDeps({});
  pm2State = { status: 'online', args: ['-i', path.join(rt, 'python/bin/python3')] }; // no launcher.py
  assert.equal((await splash.splashStatus()).owned, false);
  splash.setSplashDeps({});
  pm2State = { status: 'online', args: ['-i', path.join(rt, 'x/python/bin/python3'), path.join(rt, 'x/install/launcher.py')] };
  assert.equal((await splash.splashStatus()).owned, false);
});

test('install: missing bundled python fails with a reinstall hint', async () => {
  installedFixture([]);
  fs.rmSync(path.join(dataDir, 'cache/runtimes/splash/runtime-1.7.8/python'), { recursive: true });
  splash.setSplashDeps(baseDeps({ runStreaming: async () => { throw new Error('must not spawn'); } }));
  await assert.rejects(splash.installSplash({ model: 'inkling2-mini' }), /incomplete; reinstall/);
});

test('corrupt prepared-models.json reads as nothing prepared', async () => {
  installedFixture();
  fs.writeFileSync(path.join(dataDir, 'cache/runtimes/splash/runtime-1.7.8/prepared-models.json'), '{nope');
  assert.deepEqual((await splash.splashStatus()).preparedModels, []);
});

test('a rejecting pm2 degrades to pm2:unknown and start/stop refuse without throwing', async () => {
  installedFixture();
  splash.setSplashDeps(baseDeps({ pm2: { pm2Describe: async () => { throw new Error('boom'); }, pm2Start: async () => { pm2Calls.push('start'); }, pm2Stop: async () => {} } }));
  assert.equal((await splash.splashStatus()).pm2, 'unknown');
  assert.match((await splash.startSplash()).error, /inspect PM2/);
  assert.equal((await splash.stopSplash()).success, false);
  assert.deepEqual(pm2Calls, []);
});

test('uninstall is not gated on the port owner and removes the cache', async () => {
  installedFixture();
  probeResult = () => ({ status: 200, json: async () => ({ status: 'ready' }) });
  assert.deepEqual(await splash.uninstallSplash(), { success: true });
  assert.deepEqual(pm2Calls, []);
  assert.equal(fs.existsSync(path.join(dataDir, 'cache/runtimes/splash')), false);
});

test('uninstall stops our own process first, and refuses a foreign void-splash with the recovery command', async () => {
  installedFixture();
  pm2State = { status: 'online', args: ourArgs() };
  assert.deepEqual(await splash.uninstallSplash(), { success: true });
  assert.deepEqual(pm2Calls, [['stop']]);

  installedFixture();
  pm2Calls.length = 0;
  pm2State = { status: 'online', args: ['-i', '/elsewhere/python3'] };
  splash.setSplashDeps({});
  const res = await splash.uninstallSplash();
  assert.equal(res.success, false);
  assert.match(res.error, /pm2 delete void-splash/);
  assert.equal(fs.existsSync(path.join(dataDir, 'cache/runtimes/splash')), true);
  assert.match((await splash.stopSplash()).error, /pm2 delete void-splash/);
});

test('a process from an older runtime version is still ours (stoppable)', async () => {
  installedFixture();
  pm2State = { status: 'online', args: ourArgs(8001, '1.7.7') };
  assert.equal((await splash.splashStatus()).owned, true);
  assert.deepEqual(await splash.stopSplash(), { success: true });
});

test('an owned process on a different port does not own the probed port', async () => {
  installedFixture();
  pm2State = { status: 'online', args: ourArgs(8002) };
  probeResult = () => ({ status: 200, json: async () => ({ status: 'ready' }) });
  assert.equal((await splash.splashStatus()).state, 'external');
  assert.equal(ownershipVerdict({ probeState: 'ready', pm2: 'online', argsMatch: true, portMatch: false }).state, 'external');
  assert.equal((await splash.startSplash()).error, 'Port 8001 is in use by another process');
});

test('pm2 describe results are cached with the probe and cleared by start/stop', async () => {
  installedFixture();
  let described = 0;
  splash.setSplashDeps(baseDeps({ pm2: { pm2Describe: async () => { described += 1; return { status: 'absent' }; }, pm2Start: async () => {}, pm2Stop: async () => {} } }));
  await splash.splashStatus();
  await splash.splashStatus();
  assert.equal(described, 1);
  await splash.startSplash(); // reuses the cached describe, then invalidates it
  assert.equal(described, 1);
  await splash.splashStatus();
  assert.equal(described, 2);
});

test('readiness: an external Splash answering ready counts as ready; start/stop stay refused', async () => {
  installedFixture();
  probeResult = () => ({ status: 200, json: async () => ({ status: 'ready' }) });
  assert.equal((await splash.splashStatus()).state, 'external');
  assert.equal((await splash.splashProbeForReadiness()).state, 'ready');
  assert.equal((await splash.startSplash()).success, false);
  assert.equal((await splash.stopSplash()).success, false);
  assert.deepEqual(pm2Calls, []);
});

test('readiness: an external Splash that is not ready stays external (blocked)', async () => {
  installedFixture();
  pm2State = { status: 'online', args: ['-i', 'something', 'else'] };
  assert.equal((await splash.splashProbeForReadiness()).state, 'external');
});
