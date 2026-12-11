const test = require('node:test');
const assert = require('node:assert/strict');
const { presetSupportsVision } = require('./vision');

const P = (harness, backend, extra = {}) => ({ harness, backend, models: { medium: 'm' }, ...extra });

test('backends that always see: vision on any harness that takes images', () => {
  assert.equal(presetSupportsVision(P('direct', 'anthropic-api')), true);
  assert.equal(presetSupportsVision(P('direct', 'openai-api')), true);
  assert.equal(presetSupportsVision(P('direct', 'gemini-api')), true);
  assert.equal(presetSupportsVision(P('claude', 'claude-subscription')), true);
  assert.equal(presetSupportsVision(P('claude', 'anthropic-api')), true);
  assert.equal(presetSupportsVision(P('codex', 'codex-subscription')), true);
  assert.equal(presetSupportsVision(P('codex', 'openai-api')), true);
});

test('per-model backends see only when the preset says its model does', () => {
  for (const [h, b] of [['direct', 'ollama'], ['direct', 'splash'], ['direct', 'openai-compatible'],
    ['direct', 'nvidia-nim'], ['claude', 'splash'], ['opencode', 'opencode-account']]) {
    assert.equal(presetSupportsVision(P(h, b)), false, `${h}/${b} default`);
    assert.equal(presetSupportsVision(P(h, b, { vision: true })), true, `${h}/${b} opted in`);
    assert.equal(presetSupportsVision(P(h, b, { vision: 'yes' })), false, `${h}/${b} non-boolean`);
  }
});

test('a harness without image input never sees, whatever the preset says', () => {
  assert.equal(presetSupportsVision(P('antigravity', 'antigravity-subscription', { vision: true })), false);
});

test('the preset flag cannot turn on vision for a fixed backend, nor off for an always-on one', () => {
  assert.equal(presetSupportsVision(P('direct', 'anthropic-api', { vision: false })), true);
});

test('unknown or missing presets do not see', () => {
  assert.equal(presetSupportsVision(null), false);
  assert.equal(presetSupportsVision(P('nope', 'openai-api')), false);
  assert.equal(presetSupportsVision(P('direct', 'nope')), false);
});
