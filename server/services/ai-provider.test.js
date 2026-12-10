const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const cfg = { presets: {}, assignments: {}, runtimes: {} };
const storeFile = require.resolve(path.join(__dirname, './ai/config-store.js'));
require.cache[storeFile] = {
  id: storeFile, filename: storeFile, loaded: true,
  exports: { MASK: '••••••••', loadAiConfig: () => cfg, getConfig: () => cfg, getAssignments: () => cfg.assignments }
};
const aiProvider = require('./ai-provider');

test('a preset added after initialize is served with its current endpoint and model', () => {
  aiProvider.initialize();
  assert.equal(aiProvider.getProvider('late'), undefined);
  cfg.presets.late = {
    enabled: true, harness: 'direct', backend: 'openai-api', apiKey: 'k', models: { medium: 'm1' },
    resolved: { wire: 'openai', endpoint: 'http://one/v1' }
  };
  assert.equal(aiProvider.getProvider('late').endpoint, 'http://one/v1');
  cfg.presets.late = { ...cfg.presets.late, models: { medium: 'm2' }, resolved: { wire: 'openai', endpoint: 'http://two/v1' } };
  const p = aiProvider.getProvider('late');
  assert.equal(p.endpoint, 'http://two/v1');
  assert.equal(p.config.models.medium, 'm2');
});

test('disabled preset has no provider', () => {
  cfg.presets.late = { ...cfg.presets.late, enabled: false };
  assert.equal(aiProvider.getProvider('late'), undefined);
});
