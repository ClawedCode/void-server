const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const versionService = require('../services/version-service');
const router = require('./ai');
const splash = require('../services/ai/runtimes/splash');
const { resetJobs, runJob } = require('../services/ai/jobs');
const ollamaRuntime = require('../services/ai/runtimes/ollama');

const makeRes = () => {
  const res = new EventEmitter();
  res.headers = {}; res.chunks = []; res.writableEnded = false; res.statusCode = 200;
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.writableEnded = true; res.emit('finish'); return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = (c) => { res.chunks.push(c); };
  res.end = () => { res.writableEnded = true; res.emit('finish'); };
  return res;
};

const call = (method, url, body, { address = '127.0.0.1' } = {}) => new Promise((resolve) => {
  const req = new EventEmitter();
  Object.assign(req, { method, url, originalUrl: url, headers: { host: '127.0.0.1:4420' }, socket: { remoteAddress: address }, body });
  const res = makeRes();
  res.on('finish', () => resolve(res));
  router.handle(req, res, () => resolve(res));
});

const realIsDocker = versionService.isDocker;
let dataDir;
let settings;
let saved;
let started;

beforeEach(() => {
  resetJobs();
  versionService.isDocker = () => false;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splash-route-'));
  settings = { model: 'inkling2-mini', context: null, port: 8001, startWithServer: false };
  saved = [];
  started = 0;
  splash.setSplashDeps({
    dataDir,
    detect: async () => ({ platform: 'darwin', arch: 'arm64', macosVersion: '26.4', chip: 'Apple M4 Pro', totalMemoryGb: 48 }),
    getSettings: () => settings,
    setSettings: (p) => { saved.push(p); Object.assign(settings, p); },
    fetch: async () => { throw Object.assign(new Error('refused'), { cause: { code: 'ECONNREFUSED' } }); },
    pm2: {
      pm2Describe: async () => ({ status: 'absent' }),
      pm2Start: async () => { started += 1; },
      pm2Stop: async () => {},
    },
  });
});

afterEach(() => {
  versionService.isDocker = realIsDocker;
  splash.resetSplashDeps();
  ollamaRuntime.resetOllamaDeps();
  resetJobs();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('GET /runtimes returns splash status and an injected ollama status, with no absolute paths', async () => {
  ollamaRuntime.setOllamaDeps({ env: {}, getSettings: () => ({}), fetchImpl: async () => { throw new Error('down'); } });
  const res = await call('GET', '/runtimes');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.splash.state, 'not-installed');
  assert.deepEqual({ state: res.body.ollama.state, models: res.body.ollama.models }, { state: 'stopped', models: [] });
  assert.equal(JSON.stringify(res.body).includes(dataDir), false);
});

test('runtimes in Docker: control unavailable, Splash unavailable, Ollama status still reported (R26)', async () => {
  versionService.isDocker = () => true;
  ollamaRuntime.setOllamaDeps({ env: {}, getSettings: () => ({}), fetchImpl: async (url) => ({
    ok: true, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'llama3.2:3b' }] } : { version: '0.9.0' }),
  }) });
  const body = (await call('GET', '/runtimes')).body;
  assert.equal(body.available, false);
  assert.equal(body.reason, 'Not available in the Docker image');
  assert.deepEqual(body.splash, { available: false, reason: 'Not available in the Docker image' });
  assert.equal(body.ollama.state, 'running');
  assert.deepEqual(body.ollama.models, ['llama3.2:3b']);
  assert.equal((await call('POST', '/runtimes/splash/start', {})).body.available, false);
});

test('Docker gate runs before the access guard on Splash and software POSTs', async () => {
  versionService.isDocker = () => true;
  for (const url of ['/runtimes/splash/start', '/software/claude/install', '/runtimes/ollama/pull']) {
    const res = await call('POST', url, {}, { address: '172.17.0.1' });
    assert.equal(res.statusCode, 200, url);
    assert.deepEqual(res.body, { available: false, reason: 'Not available in the Docker image' }, url);
  }
  assert.deepEqual(saved, []);
});

test('Splash settings sent with an install refused as JOB_BUSY are not saved', async () => {
  let release;
  const held = runJob(makeRes(), new EventEmitter(), 'software:claude:install', () => new Promise((r) => { release = r; }));
  const res = await call('POST', '/runtimes/splash/install', { model: 'qwen4-35b-a3b', port: 8005 });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'JOB_BUSY');
  assert.deepEqual(saved, []);
  const stop = await call('POST', '/runtimes/splash/stop', { port: 8006 });
  assert.equal(stop.statusCode, 409);
  assert.deepEqual(saved, []);
  release();
  await held;
});

test('POST /runtimes/splash/:action: loopback only, known actions only', async () => {
  assert.equal((await call('POST', '/runtimes/splash/start', {}, { address: '192.168.1.20' })).statusCode, 403);
  const res = await call('POST', '/runtimes/splash/explode', {});
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_ACTION');
});

test('settings body is validated before anything is saved or run', async () => {
  const bad = [
    { model: 'llama3' }, { context: 12345 }, { port: 80 }, { port: 70000 }, { port: 8001.5 },
    { port: '8001' }, { startWithServer: 'yes' }, { model: 'inkling2-mini', startWithServer: 1 },
  ];
  for (const body of bad) {
    const res = await call('POST', '/runtimes/splash/start', body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.body.code, 'INVALID_SETTINGS');
  }
  assert.deepEqual(saved, []);
  assert.equal(started, 0);
});

test('valid settings persist; start without an install reports an error', async () => {
  const res = await call('POST', '/runtimes/splash/start', { context: null, port: 8002, startWithServer: true, model: 'qwen4-35b-a3b' });
  assert.deepEqual(saved, [{ model: 'qwen4-35b-a3b', context: null, port: 8002, startWithServer: true }]);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.success, false);
  assert.match(res.body.error, /not installed/);
  assert.equal(started, 0);
});

test('stop with nothing running succeeds', async () => {
  const res = await call('POST', '/runtimes/splash/stop', {});
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true });
});

test('GET /runtimes stays 200 when pm2 describe rejects', async () => {
  const dir = path.join(dataDir, 'cache/runtimes/splash/runtime-1.7.8');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'cache/runtimes/splash/active-version'), '1.7.8');
  splash.setSplashDeps({ pm2: { pm2Describe: async () => { throw new Error('boom'); }, pm2Start: async () => {}, pm2Stop: async () => {} } });
  const res = await call('GET', '/runtimes');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.splash.pm2, 'unknown');
});

test('POST actions answer redacted JSON when pm2Stop rejects', async () => {
  const rt = path.join(dataDir, 'cache/runtimes/splash/runtime-1.7.8');
  fs.mkdirSync(path.join(rt, 'python/bin'), { recursive: true });
  let stopCalled = 0;
  splash.setSplashDeps({ pm2: {
    pm2Describe: async () => ({ status: 'online', args: ['-i', path.join(rt, 'python/bin/python3'), path.join(rt, 'install/launcher.py'), 'serve'] }),
    pm2Start: async () => {},
    pm2Stop: async () => { stopCalled += 1; throw new Error(`failed at ${os.homedir()}/x`); },
  } });
  const res = await call('POST', '/runtimes/splash/uninstall', {});
  assert.equal(stopCalled, 1);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.success, false);
  assert.equal(res.body.error.includes(os.homedir()), false);
  assert.match(res.body.error, /~\/x/);
});

test('start/stop/uninstall are refused with JOB_BUSY while a job runs', async () => {
  let release;
  const held = runJob(makeRes(), new EventEmitter(), 'runtime:splash:install', () => new Promise((r) => { release = r; }));
  for (const action of ['start', 'stop', 'uninstall']) {
    const res = await call('POST', `/runtimes/splash/${action}`, {});
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'JOB_BUSY');
  }
  release();
  await held;
  assert.equal((await call('POST', '/runtimes/splash/stop', {})).statusCode, 200);
});
