const test = require('node:test');
const assert = require('node:assert/strict');
const { presetReadiness, SIGN_IN_PATTERN, resetProbeCache } = require('./readiness');

const claudeSplash = { harness: 'claude', backend: 'splash', enabled: true, models: {}, apiKey: '' };

test('stopped runtime gives startRuntime fix', async () => {
  const r = await presetReadiness(claudeSplash, { runtimeProbe: async () => ({ state: 'stopped' }) });
  assert.equal(r.ready, false);
  assert.equal(r.reason, 'Splash is stopped');
  assert.deepEqual(r.fix, { kind: 'startRuntime', runtime: 'splash' });
});

test('missing package gives installPackage fix', async () => {
  const r = await presetReadiness(claudeSplash, {
    packageStatus: async () => ({ installed: false }),
    runtimeProbe: async () => ({ state: 'ready' }),
  });
  assert.equal(r.fix.kind, 'installPackage');
  assert.equal(r.fix.package, 'claude');
});

test('direct openai-api is ready without probes', async () => {
  const r = await presetReadiness({ harness: 'direct', backend: 'openai-api', enabled: true, apiKey: 'k', models: {} }, {});
  assert.equal(r.ready, true);
  assert.equal(r.fix, null);
});

test('missing sources count as not checked', async () => {
  const r = await presetReadiness(claudeSplash, {});
  assert.equal(r.ready, true);
  assert.ok(r.checks.every((c) => c.state === 'ok'));
});

test('missing api key blocks with openSettings', async () => {
  const r = await presetReadiness({ harness: 'direct', backend: 'openai-api', enabled: true, apiKey: '', models: {} }, {});
  assert.equal(r.ready, false);
  assert.deepEqual(r.fix, { kind: 'openSettings' });
});

test('SIGN_IN_PATTERN matches sign-in failures', () => {
  assert.ok(SIGN_IN_PATTERN.test('Please run agy login to sign in'));
  assert.ok(!SIGN_IN_PATTERN.test('rate limited'));
});

test('ready runtime passes', async () => {
  const r = await presetReadiness(claudeSplash, { runtimeProbe: async () => ({ state: 'ready' }) });
  assert.equal(r.ready, true);
});

test('loading runtime has its own reason and no fix', async () => {
  const r = await presetReadiness(claudeSplash, { runtimeProbe: async () => ({ state: 'loading' }) });
  assert.equal(r.ready, false);
  assert.equal(r.reason, 'Splash is loading');
  assert.equal(r.fix, null);
});

test('unrecognized runtime names the state and opens settings', async () => {
  const r = await presetReadiness(claudeSplash, { runtimeProbe: async () => ({ state: 'unrecognized' }) });
  assert.equal(r.reason, 'Splash is unrecognized');
  assert.deepEqual(r.fix, { kind: 'openSettings' });
});

test('an Ollama preset is not blocked by a splash-only probe', async () => {
  const ollama = { harness: 'direct', backend: 'ollama', enabled: true, models: { light: 'm', medium: 'm', deep: 'm' }, apiKey: '' };
  const r = await presetReadiness(ollama, { runtimeProbe: async (id) => (id === 'splash' ? { state: 'stopped' } : undefined) });
  assert.equal(r.ready, true);
  assert.ok(r.checks.some((c) => c.id === 'runtime' && c.state === 'ok'));
});

test('an Ollama preset with Ollama stopped is blocked with a startRuntime fix', async () => {
  const ollama = { harness: 'direct', backend: 'ollama', enabled: true, models: { light: 'm', medium: 'm', deep: 'm' }, apiKey: '' };
  const r = await presetReadiness(ollama, { runtimeProbe: async (id) => (id === 'ollama' ? { state: 'stopped', models: [] } : undefined) });
  assert.equal(r.ready, false);
  assert.match(r.reason, /Ollama/);
  assert.deepEqual(r.fix, { kind: 'startRuntime', runtime: 'ollama' });
});

// openai-compatible endpoint probe
const compat = (endpoint, apiKey = '') => ({ harness: 'direct', backend: 'openai-compatible', enabled: true, endpoint, apiKey, models: {} });

test('openai-compatible: reachable endpoint is ready and sends the key as a Bearer header', async () => {
  resetProbeCache();
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return { ok: true }; };
  const r = await presetReadiness(compat('http://host-a.test:1234/v1', 'sekret'), { fetchImpl });
  assert.equal(r.ready, true);
  assert.equal(calls[0].url, 'http://host-a.test:1234/v1/models');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sekret');
  assert.ok(calls[0].opts.signal);
  assert.ok(!JSON.stringify(r).includes('sekret'));
});

test('openai-compatible: unreachable endpoint names the host and offers openSettings', async () => {
  resetProbeCache();
  const fetchImpl = async () => { throw new Error('ECONNREFUSED sekret'); };
  const r = await presetReadiness(compat('http://host-b.test:9/v1', 'sekret'), { fetchImpl });
  assert.equal(r.ready, false);
  assert.match(r.reason, /Cannot reach host-b\.test:9/);
  assert.ok(!r.reason.includes('sekret'));
  assert.deepEqual(r.fix, { kind: 'openSettings' });
});

test('openai-compatible: a non-OK answer reports the HTTP status instead of unreachable', async () => {
  resetProbeCache();
  const r = await presetReadiness(compat('http://host-c.test/v1'), { fetchImpl: async () => ({ ok: false, status: 401 }) });
  assert.equal(r.ready, false);
  assert.match(r.reason, /host-c\.test is not responding OK \(HTTP 401\)/);
  assert.doesNotMatch(r.reason, /Cannot reach/);
});

test('openai-compatible: probe is cached for 5 s per endpoint, then refreshed', async () => {
  resetProbeCache();
  let n = 0;
  let t = 1000;
  const opts = { fetchImpl: async () => { n++; return { ok: true }; }, now: () => t };
  await presetReadiness(compat('http://host-d.test/v1'), opts);
  await presetReadiness(compat('http://host-d.test/v1'), opts);
  assert.equal(n, 1);
  await presetReadiness(compat('http://host-e.test/v1'), opts);
  assert.equal(n, 2);
  t += 5001;
  await presetReadiness(compat('http://host-d.test/v1'), opts);
  assert.equal(n, 3);
});
