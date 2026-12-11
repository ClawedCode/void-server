const test = require('node:test');
const assert = require('node:assert/strict');
const { validateFallbacks, MAX_FALLBACKS } = require('./fallback-validate');

const presets = {
  a: { models: { medium: 'ma' } },
  b: { models: { light: 'mb', medium: 'mb', deep: 'mb-big' }, fallbacks: ['c'] },
  c: { models: { medium: 'mc' } },
  d: { models: {}, fallbacks: ['a'] },
};
const lists = {
  a: { success: true, models: [{ model: 'ma' }] },
  b: { success: true, models: [{ model: 'mb' }, { model: 'mb-big' }] },
  c: { success: true, models: [{ model: 'mc' }] },
  d: { success: true, models: [] },
};
const listModels = async (id) => lists[id];
const run = (id, fallbacks, extra = {}) => validateFallbacks({ id, fallbacks, presets, listModels, ...extra });

test('a valid list is accepted, de-referenced models are checked', async () => {
  const r = await run('a', ['b', 'c']);
  assert.deepEqual(r, { ok: true, fallbacks: ['b', 'c'], warnings: [] });
});

test('an empty list or null clears fallbacks', async () => {
  assert.deepEqual(await run('a', []), { ok: true, fallbacks: [], warnings: [] });
  assert.deepEqual(await run('a', null), { ok: true, fallbacks: [], warnings: [] });
});

test('shape errors: not an array, non-strings, duplicates, too many, bad ids', async () => {
  for (const bad of ['b', [1], ['b', 'b'], ['Bad Id'], Array.from({ length: MAX_FALLBACKS + 1 }, (_, i) => `p${i}`)]) {
    const r = await run('a', bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.code, 'INVALID_FALLBACKS');
  }
});

test('a preset cannot fall back to itself', async () => {
  const r = await run('a', ['a']);
  assert.equal(r.code, 'FALLBACK_SELF');
});

test('every fallback must exist', async () => {
  const r = await run('a', ['b', 'ghost']);
  assert.equal(r.code, 'FALLBACK_UNKNOWN');
  assert.match(r.error, /ghost/);
});

test('cycles through other presets are refused and the path is named', async () => {
  // b already falls back to c, so c -> b closes a loop; likewise d -> a.
  const r = await run('c', ['b']);
  assert.equal(r.code, 'FALLBACK_CYCLE');
  assert.match(r.error, /c → b → c/);
  const deeper = await validateFallbacks({ id: 'c', fallbacks: ['a'], presets: { ...presets, a: { models: { medium: 'ma' }, fallbacks: ['d'] }, d: { models: {}, fallbacks: ['c'] } }, listModels });
  assert.match(deeper.error, /c → a → d → c/);
  // Saving a new preset that b's chain does not reach back to is fine.
  assert.equal((await run('new', ['b'])).ok, true);
});

test('a cycle check sees the list being saved, not the stored one', async () => {
  const withOld = { ...presets, a: { models: { medium: 'ma' }, fallbacks: ['d'] } };
  // a currently -> d -> a (bad data); saving a with [c] removes the loop.
  const r = await validateFallbacks({ id: 'a', fallbacks: ['c'], presets: withOld, listModels });
  assert.equal(r.ok, true);
});

test('a fallback model missing from a fetched list is refused', async () => {
  const r = await validateFallbacks({
    id: 'a', fallbacks: ['b'], presets,
    listModels: async () => ({ success: true, models: [{ model: 'mb' }] }),
  });
  assert.equal(r.code, 'FALLBACK_MODEL_UNAVAILABLE');
  assert.match(r.error, /mb-big/);
});

test('a list that cannot be fetched is a warning, not a block', async () => {
  const r = await validateFallbacks({
    id: 'a', fallbacks: ['b', 'c'], presets,
    listModels: async (id) => (id === 'b' ? { success: false, error: 'ECONNREFUSED' } : lists[id]),
  });
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /"b".*ECONNREFUSED/);
  const thrown = await validateFallbacks({ id: 'a', fallbacks: ['c'], presets, listModels: async () => { throw new Error('boom'); } });
  assert.equal(thrown.ok, true);
  assert.match(thrown.warnings[0], /boom/);
});

test('a fallback without configured models is not checked against a list', async () => {
  let asked = false;
  const r = await validateFallbacks({ id: 'b', fallbacks: ['d'], presets: { ...presets, d: { models: {} } }, listModels: async () => { asked = true; return { success: true, models: [] }; } });
  assert.equal(r.ok, true);
  assert.equal(asked, false);
});

test('a disabled fallback is accepted with a warning', async () => {
  const r = await validateFallbacks({ id: 'a', fallbacks: ['c'], presets: { ...presets, c: { ...presets.c, enabled: false } }, listModels });
  assert.equal(r.ok, true);
  assert.match(r.warnings[0], /disabled/);
});
