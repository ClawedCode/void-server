const test = require('node:test');
const assert = require('node:assert/strict');
const { createCooldowns, DEFAULT_COOLDOWN_MS } = require('./cooldowns');

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};

test('a cooldown lasts waitMs and then expires', () => {
  const c = clock();
  const cd = createCooldowns({ now: c.now });
  cd.set('cloud', { kind: 'rate-limit', waitMs: 30000, message: 'slow down' });
  assert.deepEqual(cd.get('cloud'), { presetId: 'cloud', kind: 'rate-limit', until: 1_030_000, remainingMs: 30000, message: 'slow down' });
  c.advance(29999);
  assert.equal(cd.get('cloud').remainingMs, 1);
  c.advance(1);
  assert.equal(cd.get('cloud'), null);
  assert.deepEqual(cd.list(), []);
});

test('without a wait hint the default backoff for the kind applies', () => {
  const c = clock();
  const cd = createCooldowns({ now: c.now });
  cd.set('a', { kind: 'rate-limit' });
  cd.set('b', { kind: 'usage-limit' });
  assert.equal(cd.get('a').remainingMs, DEFAULT_COOLDOWN_MS['rate-limit']);
  assert.equal(cd.get('b').remainingMs, DEFAULT_COOLDOWN_MS['usage-limit']);
  assert.ok(DEFAULT_COOLDOWN_MS['usage-limit'] > DEFAULT_COOLDOWN_MS['rate-limit']);
});

test('only rate and usage limits start a cooldown', () => {
  const cd = createCooldowns({ now: () => 0 });
  for (const kind of ['auth', 'network', 'timeout', 'overloaded', 'unknown']) cd.set('x', { kind, waitMs: 1000 });
  assert.equal(cd.get('x'), null);
});

test('a later, shorter limit never shortens an existing cooldown', () => {
  const c = clock(0);
  const cd = createCooldowns({ now: c.now });
  cd.set('x', { kind: 'usage-limit', waitMs: 60000 });
  cd.set('x', { kind: 'rate-limit', waitMs: 1000 });
  assert.equal(cd.get('x').until, 60000);
  assert.equal(cd.get('x').kind, 'usage-limit');
});

test('list is sorted by expiry and clear removes one entry', () => {
  const cd = createCooldowns({ now: () => 0 });
  cd.set('late', { kind: 'rate-limit', waitMs: 9000 });
  cd.set('soon', { kind: 'rate-limit', waitMs: 1000 });
  assert.deepEqual(cd.list().map((e) => e.presetId), ['soon', 'late']);
  assert.equal(cd.clear('soon'), true);
  assert.equal(cd.clear('soon'), false);
  assert.deepEqual(cd.list().map((e) => e.presetId), ['late']);
});

test('messages are capped and waits are bounded to a day', () => {
  const cd = createCooldowns({ now: () => 0 });
  cd.set('x', { kind: 'usage-limit', waitMs: 30 * 86400000, message: 'm'.repeat(1000) });
  assert.equal(cd.get('x').remainingMs, 86400000);
  assert.equal(cd.get('x').message.length, 200);
});
