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

// ---- Usage, cooldowns, fallbacks ----

const { ledger } = require('../services/ai/usage-ledger');

const swap = (t, obj, patch) => {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, obj[k]]));
  Object.assign(obj, patch);
  t.after(() => Object.assign(obj, saved));
};

test('GET /usage aggregates the ledger over the requested range and grouping', async (t) => {
  const aiProvider = require('../services/ai-provider');
  let range;
  swap(t, ledger, {
    read: async (r) => {
      range = r;
      return [
        { ts: '2026-12-09T10:00:00.000Z', preset: 'a', backend: 'ollama', feature: 'chat', inputTokens: 5, outputTokens: 2, durationMs: 10, ok: true, attempts: 1 },
        { ts: '2026-12-09T11:00:00.000Z', preset: 'b', backend: 'openai-api', feature: 'plugin', plugin: 'void-plugin-x', inputTokens: 1, outputTokens: 1, durationMs: 10, ok: false, errorKind: 'rate-limit', attempts: 3 },
      ];
    },
  });
  swap(t, aiProvider, { getCooldowns: () => [{ presetId: 'b', kind: 'rate-limit', until: 1, remainingMs: 1, message: '' }] });
  await withServer(async (base) => {
    const res = await fetch(`${base}/usage?from=2026-12-01&to=2026-12-09&groupBy=feature`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.deepStrictEqual(range, { from: Date.parse('2026-12-01T00:00:00.000Z'), to: Date.parse('2026-12-09T23:59:59.999Z') });
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.groupBy, 'feature');
    assert.strictEqual(body.from, '2026-12-01T00:00:00.000Z');
    assert.deepStrictEqual(body.rows.map((r) => [r.key, r.calls, r.errors]), [['chat', 1, 0], ['plugin', 1, 1]]);
    assert.strictEqual(body.totals.inputTokens, 6);
    assert.strictEqual(body.cooldowns[0].presetId, 'b');
    const byPlugin = await (await fetch(`${base}/usage?groupBy=plugin`)).json();
    assert.deepStrictEqual(byPlugin.rows.map((r) => r.key), ['(core)', 'void-plugin-x']);
  });
});

test('GET /usage rejects an unknown grouping or a bad range', async () => {
  await withServer(async (base) => {
    let r = await fetch(`${base}/usage?groupBy=model`);
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_GROUP_BY');
    r = await fetch(`${base}/usage?from=soon`);
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_RANGE');
  });
});

test('GET /cooldowns lists them; DELETE /cooldowns/:id clears one and is guarded', async (t) => {
  const aiProvider = require('../services/ai-provider');
  const cleared = [];
  swap(t, aiProvider, {
    getCooldowns: () => [{ presetId: 'x', kind: 'usage-limit', until: 5, remainingMs: 5, message: 'cap' }],
    clearCooldown: (id) => { cleared.push(id); return true; },
  });
  await withServer(async (base) => {
    const list = await (await fetch(`${base}/cooldowns`)).json();
    assert.deepStrictEqual(list, { success: true, cooldowns: [{ presetId: 'x', kind: 'usage-limit', until: 5, remainingMs: 5, message: 'cap' }] });
    const denied = await fetch(`${base}/cooldowns/x`, { method: 'DELETE', headers: { origin: 'https://evil.example' } });
    assert.strictEqual(denied.status, 403);
    const ok = await fetch(`${base}/cooldowns/x`, { method: 'DELETE' });
    assert.deepStrictEqual(await ok.json(), { success: true, cleared: true });
    assert.deepStrictEqual(cleared, ['x']);
  });
});

test('POST /presets/:id/test passes the error kind through', async (t) => {
  const aiProvider = require('../services/ai-provider');
  swap(t, aiProvider, { testProvider: async () => ({ success: false, error: 'invalid x-api-key', kind: 'auth' }) });
  await withServer(async (base) => {
    const body = await (await send(`${base}/presets/p/test`, 'POST', {})).json();
    assert.deepStrictEqual(body, { success: false, error: 'invalid x-api-key', kind: 'auth' });
  });
});

const fallbackWorld = (t, { listModels } = {}) => {
  const aiProvider = require('../services/ai-provider');
  const configStore = require('../services/ai/config-store');
  const presets = {
    a: { harness: 'direct', backend: 'ollama', enabled: true, models: { medium: 'ma' } },
    b: { harness: 'direct', backend: 'ollama', enabled: true, models: { medium: 'mb' }, fallbacks: ['a'] },
  };
  const saved = [];
  swap(t, aiProvider, {
    getProviders: () => ({ presets, assignments: {} }),
    getProvider: (id) => (presets[id] ? { getModels: listModels || (async () => ({ success: true, models: [{ id: presets[id].models.medium }] })) } : undefined),
  });
  swap(t, configStore, { upsertPreset: (id, input) => { saved.push({ id, input }); return { ok: true, preset: { id, ...input } }; } });
  const embeddings = require('../services/embedding-service').getEmbeddingService();
  swap(t, embeddings, { setProvider: () => {} });
  return saved;
};

test('PUT /presets saves a valid fallback list', async (t) => {
  const saved = fallbackWorld(t);
  await withServer(async (base) => {
    const r = await send(`${base}/presets/c`, 'PUT', { harness: 'direct', backend: 'ollama', fallbacks: ['b', 'a'] });
    assert.strictEqual(r.status, 200);
    const body = await r.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.warnings, undefined);
  });
  assert.deepStrictEqual(saved[0].input.fallbacks, ['b', 'a']);
});

test('PUT /presets refuses self-reference, unknown ids and cycles without saving', async (t) => {
  const saved = fallbackWorld(t);
  await withServer(async (base) => {
    for (const [id, fallbacks, code] of [['a', ['a'], 'FALLBACK_SELF'], ['a', ['ghost'], 'FALLBACK_UNKNOWN'], ['a', ['b'], 'FALLBACK_CYCLE'], ['a', 'b', 'INVALID_FALLBACKS']]) {
      const r = await send(`${base}/presets/${id}`, 'PUT', { fallbacks });
      assert.strictEqual(r.status, 400, code);
      assert.strictEqual((await r.json()).code, code);
    }
  });
  assert.strictEqual(saved.length, 0);
});

test('PUT /presets accepts fallbacks with a warning when a model list cannot be fetched', async (t) => {
  const saved = fallbackWorld(t, { listModels: async () => ({ success: false, error: 'connect ECONNREFUSED' }) });
  await withServer(async (base) => {
    const r = await send(`${base}/presets/c`, 'PUT', { harness: 'direct', backend: 'ollama', fallbacks: ['a'] });
    assert.strictEqual(r.status, 200);
    const body = await r.json();
    assert.strictEqual(body.warnings.length, 1);
    assert.match(body.warnings[0], /ECONNREFUSED/);
  });
  assert.strictEqual(saved.length, 1);
});

test('PUT /presets refuses a fallback whose model its provider does not list', async (t) => {
  fallbackWorld(t, { listModels: async () => ({ success: true, models: [{ id: 'other' }] }) });
  await withServer(async (base) => {
    const r = await send(`${base}/presets/c`, 'PUT', { harness: 'direct', backend: 'ollama', fallbacks: ['a'] });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'FALLBACK_MODEL_UNAVAILABLE');
  });
});

test('GET /quality rejects a bad range or feature and answers rows for a valid one', async () => {
  await withServer(async (base) => {
    let r = await fetch(`${base}/quality?from=soon`);
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_RANGE');
    r = await fetch(`${base}/quality?feature=${encodeURIComponent('../x')}`);
    assert.strictEqual((await r.json()).code, 'INVALID_FEATURE');
    r = await fetch(`${base}/quality?feature=chat`);
    const body = await r.json();
    assert.strictEqual(r.status, 200);
    assert.strictEqual(body.feature, 'chat');
    assert.ok(Array.isArray(body.rows));
  });
});

test('POST /quality/bench refuses an empty pick before any model is called', async () => {
  await withServer(async (base) => {
    const r = await send(`${base}/quality/bench`, 'POST', { candidates: [] });
    assert.strictEqual(r.status, 400);
    assert.match((await r.json()).error, /Pick 1-6 presets/);
    const run = await fetch(`${base}/quality/bench/not-a-run`);
    assert.strictEqual(run.status, 400);
  });
});

test('PUT /embeddings/dimensions saves a size the model was trained for and refuses any other', async (t) => {
  const configStore = require('../services/ai/config-store');
  const embeddings = require('../services/embedding-service').getEmbeddingService();
  const saved = [];
  t.mock.method(configStore, 'setEmbeddingDimensions', (model, dimensions) => { saved.push([model, dimensions]); return { [model]: { dimensions } }; });
  t.mock.method(embeddings, 'setProvider', () => {});
  t.mock.method(console, 'log', () => {});
  await withServer(async (base) => {
    let r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: 'nomic-embed-text:latest', dimensions: 256 });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { success: true, model: 'nomic-embed-text', dimensions: 256, embeddingModels: { 'nomic-embed-text': { dimensions: 256 } } });
    // The native size and null both mean native
    r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: 'nomic-embed-text', dimensions: 768 });
    assert.strictEqual((await r.json()).dimensions, null);
    r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: 'mxbai-embed-large', dimensions: null });
    assert.strictEqual(r.status, 200);

    r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: 'nomic-embed-text', dimensions: 300 });
    assert.strictEqual(r.status, 400);
    assert.match((await r.json()).error, /can be shortened to 768, 512, 256, 128, 64/);
    r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: 'bge-m3', dimensions: 256 });
    assert.match((await r.json()).error, /native size only/);
    r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: '  ', dimensions: 256 });
    assert.strictEqual((await r.json()).code, 'INVALID_MODEL');
    r = await send(`${base}/embeddings/dimensions`, 'PUT', { model: 'nomic-embed-text', dimensions: '256' });
    assert.strictEqual((await r.json()).code, 'INVALID_DIMENSIONS');
  });
  assert.deepStrictEqual(saved, [['nomic-embed-text', 256], ['nomic-embed-text', null], ['mxbai-embed-large', null]]);
});
