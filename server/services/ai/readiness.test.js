const test = require('node:test');
const assert = require('node:assert/strict');
const { presetReadiness, SIGN_IN_PATTERN } = require('./readiness');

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
    runtimeProbe: async () => ({ state: 'running' }),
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
