const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

const state = { presets: {}, readiness: {}, providers: {}, assignment: null };

stub('./ai-provider.js', {
  getAssignment: () => state.assignment,
  getReadiness: async (id) => state.readiness[id] || { ready: true },
  getProvider: (id) => state.providers[id],
  getPreset: (id) => state.presets[id],
  getProviders: () => ({ presets: state.presets, assignments: {} })
});
stub('./prompt-service.js', {
  buildPrompt: () => ({ success: true, prompt: 'hi', template: { id: 't', name: 'T', provider: null } })
});
stub('./chat-service.js', {});
stub('./memory-query-service.js', {});
stub('./memory-extractor.js', {});
stub('./neo4j-service.js', { getNeo4jService: () => ({}) });

const { resolveProvider, executePrompt, getAvailableProviders } = require('./prompt-executor');

const okProvider = (tag) => ({ generate: async () => ({ success: true, content: tag }) });

test('not-ready assigned preset fails and never falls back to another ready preset', async () => {
  state.assignment = { preset: 'local', tier: 'medium' };
  state.readiness = { local: { ready: false, reason: 'Splash is stopped', fix: { kind: 'startRuntime', runtime: 'splash' } } };
  state.providers = { local: okProvider('local'), cloud: okProvider('cloud') };
  const r = await resolveProvider({ provider: null }, {});
  assert.equal(r.error.code, 'PRESET_NOT_READY');
  assert.equal(r.error.presetId, 'local');
  assert.equal(r.provider, undefined);
});

test('no assignment gives NO_PRESET_ASSIGNED', async () => {
  state.assignment = null;
  const r = await resolveProvider({}, {});
  assert.equal(r.error.code, 'NO_PRESET_ASSIGNED');
});

test('template pin is used and not-ready pin does not fall back', async () => {
  state.assignment = { preset: 'cloud', tier: 'light' };
  state.readiness = { pinned: { ready: false, reason: 'x', fix: { kind: 'openSettings' } } };
  state.providers = { cloud: okProvider('cloud'), pinned: okProvider('pinned') };
  const r = await resolveProvider({ provider: { preset: 'pinned' } }, {});
  assert.equal(r.error.presetId, 'pinned');
});

test('ready assignment resolves with tier', async () => {
  state.assignment = { preset: 'cloud', tier: 'deep' };
  state.readiness = {};
  const r = await resolveProvider({}, {});
  assert.equal(r.key, 'cloud');
  assert.equal(r.modelType, 'deep');
});

test('executePrompt returns code, fix, presetId on not-ready', async () => {
  state.assignment = { preset: 'local', tier: 'medium' };
  state.readiness = { local: { ready: false, reason: 'Splash is stopped', fix: { kind: 'startRuntime', runtime: 'splash' } } };
  const r = await executePrompt('t', {}, {});
  assert.deepEqual(r, {
    success: false,
    code: 'PRESET_NOT_READY',
    error: 'Splash is stopped',
    fix: { kind: 'startRuntime', runtime: 'splash' },
    presetId: 'local'
  });
});

test('sign-in failure from a harness run becomes PRESET_NOT_READY with signIn fix', async () => {
  state.assignment = { preset: 'agy', tier: 'medium' };
  state.readiness = {};
  state.presets = { agy: { harness: 'antigravity', backend: 'antigravity-subscription', enabled: true, name: 'Agy', models: {} } };
  state.providers = { agy: { generate: async () => ({ success: false, error: 'Please run agy login to sign in' }) } };
  const r = await executePrompt('t', {}, {});
  assert.equal(r.code, 'PRESET_NOT_READY');
  assert.deepEqual(r.fix, { kind: 'signIn', package: 'antigravity' });
});

test('getAvailableProviders lists enabled presets only', () => {
  state.presets = {
    a: { name: 'A', harness: 'direct', backend: 'openai-api', enabled: true, models: { light: 'x' } },
    b: { name: 'B', harness: 'direct', backend: 'openai-api', enabled: false, models: {} }
  };
  assert.deepEqual(getAvailableProviders(), [
    { key: 'a', name: 'A', harness: 'direct', backend: 'openai-api', models: { light: 'x' } }
  ]);
});

test('caller override wins over assignment', async () => {
  state.assignment = { preset: 'cloud', tier: 'light' };
  state.presets = { cloud: { enabled: true }, other: { enabled: true } };
  state.readiness = {};
  state.providers = { cloud: okProvider('cloud'), other: okProvider('other') };
  const r = await resolveProvider({}, { providerOverride: 'other' });
  assert.equal(r.key, 'other');
  assert.equal(r.source, 'override');
});

test('a resolution passed in is not resolved again', async () => {
  let calls = 0;
  state.readiness = new Proxy({}, { get: () => { calls++; return { ready: true }; } });
  const resolved = { provider: okProvider('x'), key: 'x', source: 'assigned' };
  const r = await executePrompt('t', {}, { resolved });
  assert.equal(r.success, true);
  assert.equal(calls, 0);
});

test('an override naming a preset that does not exist is ignored; the chat assignment is used', async () => {
  state.assignment = { preset: 'cloud', tier: 'light' };
  state.presets = { cloud: { enabled: true } };
  state.readiness = {};
  state.providers = { cloud: okProvider('cloud') };
  for (const stale of ['gemini-cli', 'lmstudio', 'claude-code']) {
    const r = await resolveProvider({}, { providerOverride: stale });
    assert.equal(r.error, undefined);
    assert.equal(r.key, 'cloud');
    assert.equal(r.source, 'assigned');
  }
});

test('an auth failure on an API-key backend opens settings ("Check the API key"), not sign-in', async () => {
  state.assignment = { preset: 'cl-api', tier: 'medium' };
  state.readiness = {};
  state.presets = { 'cl-api': { harness: 'claude', backend: 'anthropic-api', enabled: true, name: 'Claude API', models: {} } };
  state.providers = { 'cl-api': { generate: async () => ({ success: false, error: 'Invalid API key' }) } };
  const r = await executePrompt('t', {}, {});
  assert.equal(r.code, 'PRESET_NOT_READY');
  assert.deepEqual(r.fix, { kind: 'openSettings' });
  assert.match(r.error, /^Check the API key/);

  state.presets = { 'cl-api': { harness: 'direct', backend: 'openai-api', enabled: true, name: 'OpenAI', models: {} } };
  state.providers = { 'cl-api': { generate: async () => ({ success: false, error: '401 Unauthorized' }) } };
  const direct = await executePrompt('t', {}, {});
  assert.deepEqual(direct.fix, { kind: 'openSettings' });
});

test('executePrompt tags the call with its feature and passes servedBy/fallbackFrom through', async () => {
  state.assignment = { preset: 'cloud', tier: 'medium' };
  state.readiness = {};
  const seen = [];
  state.providers = { cloud: { generate: async (prompt, options) => { seen.push(options); return { success: true, content: 'x', servedBy: 'local', fallbackFrom: 'cloud' }; } } };
  const r = await executePrompt('t', {}, {});
  assert.equal(seen[0].feature, 'prompt');
  assert.equal(r.servedBy, 'local');
  assert.equal(r.fallbackFrom, 'cloud');
  await executePrompt('t', {}, { feature: 'audio' });
  assert.equal(seen[1].feature, 'audio');
});

test('a failed generation reports its error kind, retryability and wait', async () => {
  state.assignment = { preset: 'cloud', tier: 'medium' };
  state.readiness = {};
  state.presets = { cloud: { harness: 'direct', backend: 'openai-api', enabled: true } };
  state.providers = { cloud: { generate: async () => ({ success: false, error: 'Too many requests', kind: 'rate-limit', retryable: true, waitMs: 5000, servedBy: 'cloud' }) } };
  const r = await executePrompt('t', {}, {});
  assert.equal(r.success, false);
  assert.equal(r.kind, 'rate-limit');
  assert.equal(r.retryable, true);
  assert.equal(r.waitMs, 5000);
  assert.equal(r.servedBy, 'cloud');
});

test('a sign-in failure from a fallback names the fallback preset in the fix', async () => {
  state.assignment = { preset: 'cloud', tier: 'medium' };
  state.readiness = {};
  state.presets = {
    cloud: { harness: 'direct', backend: 'openai-api', enabled: true },
    agy: { harness: 'antigravity', backend: 'antigravity-subscription', enabled: true }
  };
  state.providers = { cloud: { generate: async () => ({ success: false, error: 'Please run agy login to sign in', kind: 'auth', servedBy: 'agy', fallbackFrom: 'cloud' }) } };
  const r = await executePrompt('t', {}, {});
  assert.equal(r.code, 'PRESET_NOT_READY');
  assert.equal(r.presetId, 'agy');
  assert.deepEqual(r.fix, { kind: 'signIn', package: 'antigravity' });
  assert.equal(r.provider, 'cloud');
});
