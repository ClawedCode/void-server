const test = require('node:test');
const assert = require('node:assert');
const { recommend, RECOMMENDATION_LADDER } = require('./recommend');
const { parseNvidiaSmi, detect, _resetCache } = require('./system-capabilities');

const cuda0 = { status: 'absent', maxVramGb: 0 };

test('splash rung', () => {
  const r = recommend({ appleSilicon: true, totalMemoryGb: 48, cuda: cuda0 }, { splashSupported: true });
  assert.strictEqual(r.runtime, 'splash');
  assert.strictEqual(r.model, 'inkling2-mini');
  assert.strictEqual(r.harness, 'claude');
  assert.strictEqual(r.presetId, 'claude-splash');
  assert.strictEqual(r.downloadBytes, 17e9);
  assert.deepStrictEqual(r.alternatives, [{ harness: 'direct', presetId: 'splash-direct' }]);
  assert.strictEqual(r.embeddingModel, 'nomic-embed-text');
  assert.strictEqual(r.warning, null);
});

test('apple silicon 24GB without splash', () => {
  const r = recommend({ appleSilicon: true, totalMemoryGb: 24, cuda: cuda0 }, { splashSupported: false });
  assert.strictEqual(r.runtime, 'ollama');
  assert.strictEqual(r.model, 'gemma4:12b');
  assert.strictEqual(r.harness, 'direct');
  assert.strictEqual(r.presetId, 'ollama');
  assert.deepStrictEqual(r.alternatives, [{ harness: 'claude', presetId: 'claude-ollama' }]);
});

test('ladder order: splash-capable mac with 24GB falls to ollama', () => {
  const r = recommend({ appleSilicon: true, totalMemoryGb: 24, cuda: cuda0 }, { splashSupported: true });
  assert.strictEqual(r.runtime, 'ollama');
  assert.strictEqual(r.model, 'gemma4:12b');
});

test('cuda 24GB', () => {
  const r = recommend({ totalMemoryGb: 16, cuda: { status: 'available', maxVramGb: 24 } }, {});
  assert.strictEqual(r.model, 'qwen2.5:14b-instruct');
  assert.strictEqual(r.harness, 'direct');
});

test('32GB RAM no gpu', () => {
  assert.strictEqual(recommend({ totalMemoryGb: 32, cuda: cuda0 }, {}).model, 'qwen2.5:14b-instruct');
});

test('cpu fallback warns', () => {
  const r = recommend({ totalMemoryGb: 16, cuda: cuda0 }, {});
  assert.strictEqual(r.model, 'qwen2.5:7b-instruct');
  assert.match(r.warning, /CPU/);
});

test('handles missing cuda', () => {
  assert.strictEqual(recommend({ totalMemoryGb: 8 }, {}).model, 'qwen2.5:7b-instruct');
  assert.ok(Array.isArray(RECOMMENDATION_LADDER));
});

test('parseNvidiaSmi', () => {
  assert.deepStrictEqual(parseNvidiaSmi('NVIDIA GeForce RTX 3090, 24576 MiB\n'), { status: 'available', maxVramGb: 24 });
  assert.deepStrictEqual(parseNvidiaSmi('A, 8192 MiB\nB, 16384 MiB\n'), { status: 'available', maxVramGb: 16 });
  assert.strictEqual(parseNvidiaSmi('garbage').status, 'unknown');
  assert.strictEqual(parseNvidiaSmi('').status, 'unknown');
});

test('detect with injected deps, cached', async () => {
  _resetCache();
  let calls = 0;
  const execFileImpl = async (cmd) => {
    calls++;
    if (cmd === 'sw_vers') return { stdout: '15.1\n' };
    return { error: { code: 'ENOENT' }, stdout: '' };
  };
  const os = { platform: () => 'darwin', arch: () => 'arm64', totalmem: () => 48 * 1024 ** 3, cpus: () => [{ model: 'Apple M4 Max' }] };
  const c = await detect({ os, execFileImpl });
  assert.strictEqual(c.appleSilicon, true);
  assert.strictEqual(c.chip, 'Apple M4 Max');
  assert.strictEqual(c.macosVersion, '15.1');
  assert.strictEqual(c.totalMemoryGb, 48);
  assert.strictEqual(c.cuda.status, 'absent');
  const n = calls;
  await detect({ os, execFileImpl });
  assert.strictEqual(calls, n);
  _resetCache();
});

test('detect: nvidia-smi other error is unknown', async () => {
  _resetCache();
  const os = { platform: () => 'linux', arch: () => 'x64', totalmem: () => 16 * 1024 ** 3, cpus: () => [{ model: 'x' }] };
  const c = await detect({ os, execFileImpl: async () => ({ error: { code: 1 }, stdout: '' }) });
  assert.strictEqual(c.cuda.status, 'unknown');
  assert.strictEqual(c.macosVersion, null);
  _resetCache();
});
