const test = require('node:test');
const assert = require('node:assert');
const { EmbeddingService } = require('./embedding-service');

const noConfig = () => ({ presets: {}, assignments: {}, runtimes: {} });
const okFetch = (models = ['nomic-embed-text']) => async () => ({
  ok: true,
  json: async () => ({ data: models.map((id) => ({ id })) }),
});
const make = (opts = {}) => new EmbeddingService({ env: {}, getConfig: noConfig, fetchImpl: okFetch(), ...opts });

test('getFullStatus lists only the ollama provider', async () => {
  const status = await make().getFullStatus();
  assert.deepStrictEqual(Object.keys(status.providers), ['ollama']);
  assert.strictEqual(status.recommendation, undefined);
  assert.strictEqual(status.providers.ollama.available, true);
});

test('OLLAMA_URL drives apiUrl when no embeddings assignment', async () => {
  const status = await make({ env: { OLLAMA_URL: 'http://x:11434/v1' } }).getFullStatus();
  assert.ok(status.apiUrl.startsWith('http://x:11434'));
  assert.strictEqual(status.model, 'nomic-embed-text');
});

test('defaults to localhost ollama and OLLAMA_EMBEDDING_MODEL', () => {
  const svc = make({ env: { OLLAMA_EMBEDDING_MODEL: 'mxbai-embed-large' } });
  assert.strictEqual(svc.apiUrl, 'http://127.0.0.1:11434/v1');
  assert.strictEqual(svc.model, 'mxbai-embed-large');
});

test('embeddings assignment wins: endpoint from preset, model from assignment', () => {
  const cfg = {
    presets: { local: { harness: 'direct', backend: 'ollama', models: {}, endpoint: 'http://gpu-box:11434' } },
    assignments: { embeddings: { preset: 'local', model: 'bge-m3' } },
    runtimes: {},
  };
  const svc = make({ getConfig: () => cfg, env: { OLLAMA_URL: 'http://ignored:1/v1' } });
  assert.ok(svc.apiUrl.startsWith('http://gpu-box:11434'), svc.apiUrl);
  assert.strictEqual(svc.model, 'bge-m3');
});

test('assignment naming a missing preset falls back to env', () => {
  const cfg = { presets: {}, assignments: { embeddings: { preset: 'gone', model: 'x' } }, runtimes: {} };
  const svc = make({ getConfig: () => cfg });
  assert.strictEqual(svc.apiUrl, 'http://127.0.0.1:11434/v1');
  assert.strictEqual(svc.model, 'nomic-embed-text');
});

test('EMBEDDING_PROVIDER=lmstudio is ignored (Ollama only)', async () => {
  const svc = make({ env: { EMBEDDING_PROVIDER: 'lmstudio' } });
  await svc.initialize();
  assert.strictEqual(svc.activeProvider, 'ollama');
});

test('isAvailable false when no embedding model listed', async () => {
  const svc = make({ fetchImpl: okFetch(['llama3']) });
  assert.strictEqual(await svc.isAvailable(), false);
});

test('generateEmbedding posts to the resolved endpoint with the model', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'nomic-embed-text' }] }) };
    return { ok: true, json: async () => ({ data: [{ embedding: [1, 2] }] }) };
  };
  const svc = make({ fetchImpl, env: { OLLAMA_URL: 'http://x:11434/v1' } });
  assert.deepStrictEqual(await svc.generateEmbedding('hi'), [1, 2]);
  const post = calls.find((c) => c.url.endsWith('/embeddings'));
  assert.strictEqual(post.url, 'http://x:11434/v1/embeddings');
  assert.strictEqual(JSON.parse(post.init.body).model, 'nomic-embed-text');
});

test('a corrupt ai-providers.json leaves embeddings unavailable instead of throwing', async () => {
  const corrupt = () => { const e = new Error('ai-providers.json is not valid JSON; fix or remove it'); e.code = 'CONFIG_CORRUPT'; throw e; };
  const svc = make({ getConfig: corrupt });
  assert.strictEqual(svc.apiUrl, null);
  assert.strictEqual(await svc.checkProvider(), false);
  assert.strictEqual(await svc.isAvailable(), false);
});

test('getDimension probes the model once and caches the size per model', async () => {
  let posts = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'nomic-embed-text' }] }) };
    posts++;
    return { ok: true, json: async () => ({ data: [{ embedding: [0.1, 0.2, 0.3] }] }) };
  };
  const svc = make({ fetchImpl });
  assert.strictEqual(svc.getStatus().dimensions, null, 'unknown until probed, never assumed');
  assert.strictEqual(await svc.getDimension(), 3);
  assert.strictEqual(await svc.getDimension(), 3);
  assert.strictEqual(posts, 1);
  assert.strictEqual(svc.getStatus().dimensions, 3);
  svc.setModel('other-embed');
  assert.strictEqual(await svc.getDimension(), 3);
  assert.strictEqual(posts, 2, 'a model change probes again');
});

test('getDimension is null when the embedding model is unreachable', async () => {
  const svc = make({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.strictEqual(await svc.getDimension(), null);
});

test('generateEmbeddingsBatch lines results up with the input, by index', async () => {
  const fetchImpl = async (url, { body } = {}) => {
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'nomic-embed-text' }] }) };
    const { input } = JSON.parse(body);
    const data = input.map((text, index) => ({ index, embedding: [text.length] })).reverse();
    return { ok: true, json: async () => ({ data }) };
  };
  const svc = make({ fetchImpl });
  assert.deepStrictEqual(await svc.generateEmbeddingsBatch(['a', 'bb', 'ccc'], { batchSize: 2 }), [[1], [2], [3]]);
});

test('generateEmbeddingsBatch returns nulls for a batch the model did not answer', async () => {
  let posts = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'nomic-embed-text' }] }) };
    posts++;
    if (posts === 2) throw new Error('ECONNREFUSED');
    return { ok: true, json: async () => ({ data: [{ index: 0, embedding: [1] }] }) };
  };
  const svc = make({ fetchImpl });
  assert.deepStrictEqual(await svc.generateEmbeddingsBatch(['a', 'b'], { batchSize: 1 }), [[1], null]);
});
