const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const router = require('./ai');

// Only requests rejected before any config is read or written.
const withServer = async (fn) => {
  const app = express();
  app.use(express.json());
  app.use('/api/ai', router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}/api/ai`); } finally { server.close(); }
};

const send = (url, method, body) => fetch(url, {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('PUT /presets rejects bad ids, unknown harness and unknown backend', async () => {
  await withServer(async (base) => {
    let r = await send(`${base}/presets/Bad%20Id`, 'PUT', { harness: 'direct', backend: 'ollama' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_ID');
    r = await send(`${base}/presets/ok`, 'PUT', { harness: 'nope', backend: 'ollama' });
    assert.strictEqual((await r.json()).code, 'UNKNOWN_HARNESS');
    r = await send(`${base}/presets/ok`, 'PUT', { harness: 'direct', backend: 'bogus' });
    assert.strictEqual((await r.json()).code, 'UNKNOWN_BACKEND');
  });
});

test('PUT /assignments only accepts chat and embeddings', async () => {
  await withServer(async (base) => {
    const r = await send(`${base}/assignments`, 'PUT', { other: { preset: 'a' } });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_ASSIGNMENTS');
  });
});

test('PUT /presets validates timeout and apiKey before anything is read or saved', async () => {
  await withServer(async (base) => {
    for (const timeout of ['5000', null, true, {}]) {
      const r = await send(`${base}/presets/ok`, 'PUT', { harness: 'direct', backend: 'ollama', timeout });
      assert.strictEqual(r.status, 400, JSON.stringify(timeout));
      assert.strictEqual((await r.json()).code, 'INVALID_TIMEOUT');
    }
    for (const apiKey of [42, { k: 1 }, ['x'], true]) {
      const r = await send(`${base}/presets/ok`, 'PUT', { harness: 'direct', backend: 'ollama', apiKey });
      assert.strictEqual(r.status, 400, JSON.stringify(apiKey));
      assert.strictEqual((await r.json()).code, 'INVALID_API_KEY');
    }
  });
});

test('PUT /presets clamps timeout to 1 s - 30 min', async () => {
  const configStore = require('../services/ai/config-store');
  const aiProvider = require('../services/ai-provider');
  const realUpsert = configStore.upsertPreset;
  const realGetProviders = aiProvider.getProviders;
  const seen = [];
  configStore.upsertPreset = (id, input) => { seen.push(input.timeout); return { ok: true, preset: { id } }; };
  aiProvider.getProviders = () => ({ presets: {}, assignments: {} });
  const embeddings = require('../services/embedding-service').getEmbeddingService();
  const realSetProvider = embeddings.setProvider;
  embeddings.setProvider = () => {};
  try {
    await withServer(async (base) => {
      for (const timeout of [5, 999.4, 60000, 99999999]) {
        const r = await send(`${base}/presets/ok`, 'PUT', { harness: 'direct', backend: 'ollama', timeout });
        assert.strictEqual(r.status, 200);
      }
    });
  } finally {
    configStore.upsertPreset = realUpsert;
    aiProvider.getProviders = realGetProviders;
    embeddings.setProvider = realSetProvider;
  }
  assert.deepStrictEqual(seen, [1000, 1000, 60000, 1800000]);
});

test('GET /presets/:id/models normalizes every provider shape to [{ model, label? }]', async () => {
  const aiProvider = require('../services/ai-provider');
  const real = aiProvider.getProvider;
  const lists = {
    openai: [{ id: 'gpt-x', name: 'gpt-x', owned_by: 'o' }, { id: 'gpt-y', name: 'GPT Y' }],
    base: [{ type: 'medium', model: 'm1', description: 'Balanced' }, { type: 'deep', model: 'm1' }],
    harness: [{ type: 'a', model: 'agy-1', description: 'Agy One' }, 'plain-id', { nothing: true }],
  };
  aiProvider.getProvider = (id) => (lists[id] ? { getModels: async () => ({ success: true, models: lists[id] }) } : undefined);
  try {
    await withServer(async (base) => {
      let body = await (await fetch(`${base}/presets/openai/models`)).json();
      assert.deepStrictEqual(body, { success: true, models: [{ model: 'gpt-x' }, { model: 'gpt-y', label: 'GPT Y' }] });
      body = await (await fetch(`${base}/presets/base/models`)).json();
      assert.deepStrictEqual(body.models, [{ model: 'm1', label: 'Balanced' }]);
      body = await (await fetch(`${base}/presets/harness/models`)).json();
      assert.deepStrictEqual(body.models, [{ model: 'agy-1', label: 'Agy One' }, { model: 'plain-id' }]);
      const missing = await fetch(`${base}/presets/none/models`);
      assert.strictEqual(missing.status, 400);
    });
  } finally {
    aiProvider.getProvider = real;
  }
});

test('the Anthropic provider lists the catalog model ids', async () => {
  const AnthropicProvider = require('../services/providers/anthropic-provider');
  const { backendById } = require('../services/ai/backends');
  const result = await new AnthropicProvider({ models: {} }).getModels();
  const ids = result.models.map((m) => m.id);
  assert.deepStrictEqual(ids, [...new Set(Object.values(backendById('anthropic-api').models))]);
  assert.strictEqual(router.normalizeModels(result.models).length, ids.length);
});

test('GET /presets/:id/models is behind requireLocalOrAdmin', async () => {
  await withServer(async (base) => {
    const r = await fetch(`${base}/presets/x/models`, { headers: { origin: 'https://evil.example' } });
    assert.strictEqual(r.status, 403);
  });
});

test('a corrupt ai-providers.json answers 500 CONFIG_CORRUPT with a clear message', async () => {
  const aiProvider = require('../services/ai-provider');
  const real = aiProvider.getProviders;
  aiProvider.getProviders = () => {
    const err = new Error('ai-providers.json is not valid JSON; fix or remove it');
    err.code = 'CONFIG_CORRUPT';
    throw err;
  };
  try {
    await withServer(async (base) => {
      for (const url of [`${base}/presets`, `${base}/assignments`]) {
        const r = await fetch(url);
        assert.strictEqual(r.status, 500);
        assert.deepStrictEqual(await r.json(), {
          success: false, code: 'CONFIG_CORRUPT', error: 'ai-providers.json is not valid JSON; fix or remove it',
        });
      }
    });
  } finally {
    aiProvider.getProviders = real;
  }
});
