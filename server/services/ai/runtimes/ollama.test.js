const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const ollama = require('./ollama');

const json = (body, ok = true) => ({ ok, json: async () => body });
const fakeFetch = (calls, { up = true } = {}) => async (url, opts) => {
  calls.push({ url, opts });
  if (!up) throw new Error('ECONNREFUSED');
  return url.endsWith('/api/version') ? json({ version: '0.5.1' }) : json({ models: [{ name: 'llama3.2:3b' }, { name: 'nomic-embed-text:latest' }] });
};

beforeEach(() => ollama.resetOllamaDeps());
afterEach(() => ollama.resetOllamaDeps());

test('endpoint: OLLAMA_URL wins and loses /v1', () => {
  assert.equal(ollama.ollamaEndpoint({ OLLAMA_URL: 'http://h:11434/v1' }), 'http://h:11434');
  assert.equal(ollama.ollamaEndpoint({ OLLAMA_URL: 'http://h:11434/v1/' }, { endpoint: 'http://y:1' }), 'http://h:11434');
});
test('endpoint: settings, then default', () => {
  assert.equal(ollama.ollamaEndpoint({}, { endpoint: 'http://y:1' }), 'http://y:1');
  assert.equal(ollama.ollamaEndpoint({}, { endpoint: null }), 'http://127.0.0.1:11434');
  assert.equal(ollama.ollamaEndpoint({}), 'http://127.0.0.1:11434');
});
test('startHint by platform', () => {
  assert.match(ollama.startHintFor('darwin'), /brew services/);
  assert.equal(ollama.startHintFor('linux'), 'docker compose --profile ollama up -d');
});

test('running status lists models and caches for 5s', async () => {
  const calls = [];
  let t = 1000;
  ollama.setOllamaDeps({ fetchImpl: fakeFetch(calls), env: {}, getSettings: () => ({}), platform: 'darwin', now: () => t });
  const s = await ollama.ollamaStatus();
  assert.deepEqual({ state: s.state, version: s.version, models: s.models }, { state: 'running', version: '0.5.1', models: ['llama3.2:3b', 'nomic-embed-text:latest'] });
  assert.match(s.startHint, /brew services/);
  assert.equal(calls.length, 2);
  t += 4000; await ollama.ollamaStatus();
  assert.equal(calls.length, 2);
  t += 2000; await ollama.ollamaStatus();
  assert.equal(calls.length, 4);
  ollama.invalidateOllamaStatus(); await ollama.ollamaStatus();
  assert.equal(calls.length, 6);
});

test('unreachable -> stopped; probe maps to readiness vocabulary', async () => {
  ollama.setOllamaDeps({ fetchImpl: fakeFetch([], { up: false }), env: {}, getSettings: () => ({}) });
  const s = await ollama.ollamaStatus();
  assert.deepEqual({ state: s.state, version: s.version, models: s.models }, { state: 'stopped', version: null, models: [] });
  assert.deepEqual(await ollama.ollamaProbeForReadiness(), { state: 'stopped', models: [] });
});

test('credentials are stripped from the endpoint and sent as a header', async () => {
  const calls = [];
  ollama.setOllamaDeps({ fetchImpl: fakeFetch(calls), env: { OLLAMA_URL: 'http://u:p%40ss@h:11434/v1' }, getSettings: () => ({}) });
  const s = await ollama.ollamaStatus();
  assert.equal(s.endpoint, 'http://h:11434');
  assert.ok(calls.every((c) => !c.url.includes('@') && c.url.startsWith('http://h:11434/api/')));
  assert.equal(calls[0].opts.headers.Authorization, `Basic ${Buffer.from('u:p@ss').toString('base64')}`);
  assert.ok(!JSON.stringify(s).includes('p@ss'));
});
