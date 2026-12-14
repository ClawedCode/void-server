const test = require('node:test');
const assert = require('node:assert/strict');
const { createCallChain, backoffDelay, DEFAULT_POLICY } = require('./call-chain');
const { createCooldowns } = require('./cooldowns');

// A fake world: presets, scripted provider replies, a manual clock and recorded sleeps, ledger lines and logs.
const world = ({ presets, replies, ready = {}, random = () => 0, policy } = {}) => {
  let t = 1_000_000;
  const w = { calls: [], sleeps: [], lines: [], logs: [] };
  const now = () => t;
  const cooldowns = createCooldowns({ now });
  const providerFor = (id) => {
    const p = presets[id];
    if (!p || p.enabled === false) return undefined;
    return {
      generate: async (prompt, options) => {
        w.calls.push({ id, prompt, options });
        const script = replies[id] || [];
        const step = script.length > 1 ? script.shift() : script[0];
        t += step?.takesMs ?? 10;
        if (step instanceof Error) throw step;
        if (step?.throws) throw step.throws;
        return { model: p.models?.medium, ...step };
      },
    };
  };
  const chain = createCallChain({
    providerFor,
    presetOf: (id) => presets[id] || null,
    isReady: async (id) => ({ ready: ready[id] !== false, reason: 'stopped' }),
    record: async (line) => { w.lines.push(line); },
    cooldowns,
    sleep: async (ms) => { w.sleeps.push(ms); t += ms; },
    now,
    random,
    log: (m) => w.logs.push(m),
    policy,
  });
  return { ...w, chain, cooldowns, advance: (ms) => { t += ms; }, now };
};

const P = (extra = {}) => ({ enabled: true, harness: 'direct', backend: 'openai-api', models: { medium: 'm' }, ...extra });
const ok = (content = 'hello', extra = {}) => ({ success: true, content, usage: { prompt_tokens: 3, completion_tokens: 2 }, ...extra });
const rate = (extra = {}) => ({ success: false, error: 'Too many requests', httpStatus: 429, ...extra });

test('success: one call, one ledger line, reasoning stripped, servedBy set, routing options not sent', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [ok('<think>hmm</think>\nAnswer')] } });
  const r = await w.chain.call('a', 'prompt', { modelType: 'deep', feature: 'chat', plugin: 'void-plugin-x' });
  assert.equal(r.success, true);
  assert.equal(r.content, 'Answer');
  assert.equal(r.reasoning, 'hmm', 'the reasoning is returned apart from the answer');
  assert.equal(r.servedBy, 'a');
  assert.equal(r.fallbackFrom, undefined);
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.calls[0].options, { modelType: 'deep' });
  assert.equal(w.lines.length, 1);
  assert.deepEqual(w.lines[0], {
    ts: new Date(1_000_000).toISOString(), preset: 'a', backend: 'openai-api', harness: 'direct', model: 'm',
    feature: 'chat', plugin: 'void-plugin-x', inputTokens: 3, outputTokens: 2, durationMs: 10, ok: true, attempts: 1,
  });
});

test('backoffDelay: exponential, jittered into [half, full], capped, and never below the server wait', () => {
  const policy = { ...DEFAULT_POLICY, baseDelayMs: 1000, maxDelayMs: 4000 };
  assert.equal(backoffDelay(1, undefined, policy, () => 0), 500);
  assert.equal(backoffDelay(1, undefined, policy, () => 1), 1000);
  assert.equal(backoffDelay(2, undefined, policy, () => 0), 1000);
  assert.equal(backoffDelay(3, undefined, policy, () => 1), 4000);
  assert.equal(backoffDelay(9, undefined, policy, () => 1), 4000);
  assert.equal(backoffDelay(1, 7000, policy, () => 0), 7000);
});

test('retryable failures retry the same preset with backoff, then succeed', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [rate(), rate(), ok()] } });
  const r = await w.chain.call('a', 'p', { feature: 'chat' });
  assert.equal(r.success, true);
  assert.equal(w.calls.length, 3);
  assert.deepEqual(w.sleeps, [500, 1000]);
  assert.equal(w.lines.length, 1);
  assert.equal(w.lines[0].attempts, 3);
  assert.equal(w.cooldowns.get('a'), null);
});

test('a Retry-After wait is honoured when it fits the time budget', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [rate({ headers: { 'retry-after': '5' } }), ok()] } });
  await w.chain.call('a', 'p');
  assert.deepEqual(w.sleeps, [5000]);
});

test('after the attempts run out the next fallback is tried, the primary cools down, and the hop is visible', async () => {
  const w = world({
    presets: { a: P({ fallbacks: ['b'] }), b: P({ backend: 'ollama', models: { medium: 'local' } }) },
    replies: { a: [rate()], b: [ok('from b')] },
  });
  const r = await w.chain.call('a', 'p', { feature: 'plugin' });
  assert.equal(r.success, true);
  assert.equal(r.content, 'from b');
  assert.equal(r.servedBy, 'b');
  assert.equal(r.fallbackFrom, 'a');
  assert.deepEqual(w.calls.map((c) => c.id), ['a', 'a', 'a', 'b']);
  assert.equal(w.lines.length, 1);
  assert.equal(w.lines[0].preset, 'b');
  assert.equal(w.lines[0].backend, 'ollama');
  assert.equal(w.lines[0].fallbackFrom, 'a');
  assert.equal(w.lines[0].attempts, 4);
  assert.equal(w.cooldowns.get('a').kind, 'rate-limit');
  assert.ok(w.logs.some((l) => /a.*rate-limit.*b/.test(l)), w.logs.join('\n'));
});

test('a preset in cooldown is skipped without a call; with no fallback the caller gets the remaining wait', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [ok()] } });
  w.cooldowns.set('a', { kind: 'usage-limit', waitMs: 120000, message: 'cap' });
  w.advance(20000);
  const r = await w.chain.call('a', 'p');
  assert.equal(r.success, false);
  assert.equal(r.kind, 'usage-limit');
  assert.equal(r.retryable, true);
  assert.equal(r.waitMs, 100000);
  assert.match(r.error, /cooling down/);
  assert.equal(w.calls.length, 0);
  assert.equal(w.lines.length, 1);
  assert.equal(w.lines[0].attempts, 0);
  assert.equal(w.lines[0].errorKind, 'usage-limit');
});

test('a preset in cooldown falls through to its fallback', async () => {
  const w = world({ presets: { a: P({ fallbacks: ['b'] }), b: P() }, replies: { a: [ok('a')], b: [ok('b')] } });
  w.cooldowns.set('a', { kind: 'rate-limit', waitMs: 60000 });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.servedBy, 'b');
  assert.deepEqual(w.calls.map((c) => c.id), ['b']);
});

test('a wait longer than the budget skips the retries, cools down for that long, and falls back', async () => {
  const w = world({
    presets: { a: P({ fallbacks: ['b'] }), b: P() },
    replies: { a: [{ success: false, error: 'usage limit reached. Try again in 2 hours.' }], b: [ok()] },
  });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.servedBy, 'b');
  assert.deepEqual(w.sleeps, []);
  assert.equal(w.calls.filter((c) => c.id === 'a').length, 1);
  assert.equal(w.cooldowns.get('a').remainingMs, 2 * 3600000 - 10);
});

test('non-retryable kinds stop at once: no retry and no fallback', async () => {
  const cases = [
    ['auth', { success: false, error: 'invalid x-api-key', httpStatus: 401 }],
    ['billing', { success: false, error: 'Your credit balance is too low', httpStatus: 400 }],
    ['refusal', { success: false, error: 'No content in response', stopReason: 'refusal' }],
    ['truncated', { success: false, error: 'No content in response', stopReason: 'length' }],
    ['unknown', { success: false, error: 'weird' }],
  ];
  for (const [kind, reply] of cases) {
    const w = world({ presets: { a: P({ fallbacks: ['b'] }), b: P() }, replies: { a: [reply], b: [ok()] } });
    const r = await w.chain.call('a', 'p');
    assert.equal(r.success, false, kind);
    assert.equal(r.kind, kind);
    assert.equal(r.retryable, false);
    assert.deepEqual(w.calls.map((c) => c.id), ['a'], kind);
    assert.deepEqual(w.sleeps, []);
    assert.equal(w.lines[0].errorKind, kind);
  }
});

test('out of memory is not retried on the same preset but does fall back', async () => {
  const w = world({
    presets: { a: P({ fallbacks: ['b'] }), b: P() },
    replies: { a: [{ success: false, error: 'model requires more system memory (12 GiB) than is available (8 GiB)', httpStatus: 500 }], b: [ok()] },
  });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.servedBy, 'b');
  assert.deepEqual(w.calls.map((c) => c.id), ['a', 'b']);
});

test('a thrown network error is classified and retried', async () => {
  const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const w = world({ presets: { a: P() }, replies: { a: [err, ok()] } });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.success, true);
  assert.equal(w.calls.length, 2);
});

test('when every option fails the last failure is returned with its kind', async () => {
  const w = world({ presets: { a: P({ fallbacks: ['b'] }), b: P() }, replies: { a: [rate()], b: [{ success: false, error: 'socket hang up' }] } });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.success, false);
  assert.equal(r.kind, 'network');
  assert.equal(r.servedBy, 'b');
  assert.equal(r.fallbackFrom, 'a');
  assert.equal(w.lines.length, 1);
  assert.equal(w.lines[0].ok, false);
});

test('fallbacks are tried in order; not-ready, disabled and missing ones are skipped with a log', async () => {
  const w = world({
    presets: { a: P({ fallbacks: ['gone', 'off', 'cold', 'c', 'd'] }), off: P({ enabled: false }), cold: P(), c: P(), d: P() },
    replies: { a: [rate()], c: [{ success: false, error: 'Overloaded', httpStatus: 529 }], d: [ok('d')] },
    ready: { cold: false },
  });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.servedBy, 'd');
  assert.deepEqual([...new Set(w.calls.map((c) => c.id))], ['a', 'c', 'd']);
  for (const id of ['gone', 'off', 'cold']) assert.ok(w.logs.some((l) => l.includes(`"${id}"`)), id);
});

test('chains expand breadth-first through fallbacks of fallbacks, without looping', () => {
  const presets = { a: P({ fallbacks: ['b', 'c'] }), b: P({ fallbacks: ['d', 'a'] }), c: P({ fallbacks: ['b'] }), d: P() };
  const w = world({ presets, replies: {} });
  assert.deepEqual(w.chain.expandChain('a'), ['a', 'b', 'c', 'd']);
});

test('retries stop when the total time budget would be exceeded', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [{ success: false, error: 'Harness timed out', errorCode: 'timeout', takesMs: 59900 }] } });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.kind, 'timeout');
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.sleeps, []);
});

test('fallback: false (preset test) never leaves the preset', async () => {
  const w = world({ presets: { a: P({ fallbacks: ['b'] }), b: P() }, replies: { a: [rate()], b: [ok()] } });
  const r = await w.chain.call('a', 'p', {}, { feature: 'test', fallback: false });
  assert.equal(r.success, false);
  assert.deepEqual([...new Set(w.calls.map((c) => c.id))], ['a']);
  assert.equal(w.lines[0].feature, 'test');
});

test('output that is only reasoning becomes a truncated failure; a length stop with text stays a success', async () => {
  const w = world({ presets: { a: P({ fallbacks: ['b'] }), b: P() }, replies: { a: [ok('<think>still going')], b: [ok()] } });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.success, false);
  assert.equal(r.kind, 'truncated');
  assert.equal(r.content, undefined);
  const w2 = world({ presets: { a: P() }, replies: { a: [ok('partial', { stopReason: 'length' })] } });
  const r2 = await w2.chain.call('a', 'p');
  assert.equal(r2.success, true);
  assert.equal(r2.truncated, true);
  assert.equal(w2.lines[0].truncated, true);
});

test('provider internals (headers, raw error fields) are not passed back to callers', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [{ success: false, error: 'bad', httpStatus: 400, headers: { 'x-a': '1' }, errorType: 't', errorDetail: 'd' }] } });
  const r = await w.chain.call('a', 'p');
  assert.equal(r.headers, undefined);
  assert.equal(r.errorType, undefined);
  assert.equal(r.errorDetail, undefined);
  assert.equal(r.error, 'bad');
});

// --- Images ---------------------------------------------------------------------------------------------------
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const BLIND = (extra = {}) => P({ backend: 'ollama', models: { medium: 'text-only' }, ...extra }); // per-model, not opted in
const SEEING = (extra = {}) => P({ backend: 'ollama', models: { medium: 'llava' }, vision: true, ...extra });

test('images are validated once and handed to the provider normalized; the ledger counts them', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [ok('a cat')] } });
  const r = await w.chain.call('a', 'what is this?', { images: [{ data: PNG.toString('base64'), mimeType: 'image/gif' }], feature: 'chat' });
  assert.equal(r.success, true);
  const sent = w.calls[0].options.images;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mimeType, 'image/png'); // sniffed, not the claimed type
  assert.equal(sent[0].base64, PNG.toString('base64'));
  assert.equal(w.lines[0].images, 1);
  assert.equal(JSON.stringify(w.lines[0]).includes(PNG.toString('base64')), false);
});

test('text-only calls are unchanged: no images option reaches the provider and the ledger has no image count', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [ok()] } });
  await w.chain.call('a', 'p', { modelType: 'light', images: [] });
  assert.deepEqual(w.calls[0].options, { modelType: 'light' });
  assert.equal('images' in w.lines[0], false);
});

test('invalid images fail as unsupported-input before any provider is contacted', async () => {
  const w = world({ presets: { a: P({ fallbacks: ['b'] }), b: P() }, replies: { a: [ok()], b: [ok()] } });
  const r = await w.chain.call('a', 'p', { images: [{ data: Buffer.from('<svg/>') }] });
  assert.equal(r.success, false);
  assert.equal(r.kind, 'unsupported-input');
  assert.equal(r.retryable, false);
  assert.match(r.error, /png, jpeg, webp or gif/);
  assert.equal(w.calls.length, 0);
  assert.equal(w.lines.length, 1);
  assert.equal(w.lines[0].errorKind, 'unsupported-input');
  assert.equal(w.lines[0].images, 1);
});

test('image paths resolve only inside the roots the caller allows', async () => {
  const w = world({ presets: { a: P() }, replies: { a: [ok()] } });
  const r = await w.chain.call('a', 'p', { images: [{ path: '/etc/hosts' }] }, { imageRoots: ['/nonexistent-root'] });
  assert.equal(r.kind, 'unsupported-input');
  assert.match(r.error, /outside/);
  assert.equal(w.calls.length, 0);
});

test('with images, presets that cannot see are skipped and a vision-capable fallback answers', async () => {
  const w = world({
    presets: { blind: BLIND({ fallbacks: ['blind2', 'eyes'] }), blind2: BLIND(), eyes: SEEING() },
    replies: { blind: [ok('nope')], blind2: [ok('nope')], eyes: [ok('a cat')] },
  });
  const r = await w.chain.call('blind', 'p', { images: [{ data: PNG }] });
  assert.equal(r.success, true);
  assert.equal(r.content, 'a cat');
  assert.equal(r.servedBy, 'eyes');
  assert.equal(r.fallbackFrom, 'blind');
  assert.deepEqual(w.calls.map((c) => c.id), ['eyes']);
  assert.ok(w.logs.some((l) => /blind.*can't take images/.test(l)));
  assert.equal(w.lines[0].fallbackFrom, 'blind');
});

test('the same blind preset still answers text-only calls', async () => {
  const w = world({ presets: { blind: BLIND({ fallbacks: ['eyes'] }), eyes: SEEING() }, replies: { blind: [ok('text')], eyes: [ok()] } });
  const r = await w.chain.call('blind', 'p', {});
  assert.equal(r.servedBy, 'blind');
});

test('with images and no vision-capable preset in the chain: unsupported-input, nothing contacted', async () => {
  const w = world({ presets: { blind: BLIND({ fallbacks: ['blind2'] }), blind2: BLIND() }, replies: { blind: [ok()], blind2: [ok()] } });
  const r = await w.chain.call('blind', 'p', { images: [{ data: PNG }] });
  assert.equal(r.success, false);
  assert.equal(r.kind, 'unsupported-input');
  assert.match(r.error, /Preset "blind" can't take images/);
  assert.equal(r.servedBy, 'blind');
  assert.equal(w.calls.length, 0);
  assert.equal(w.lines[0].errorKind, 'unsupported-input');
});

test('a provider rejecting the images is not retried; the chain moves on only to presets that can see', async () => {
  const w = world({
    presets: { a: SEEING({ fallbacks: ['blind', 'b'] }), blind: BLIND(), b: SEEING() },
    replies: { a: [{ success: false, httpStatus: 400, error: 'model does not support images' }], blind: [ok()], b: [ok('seen')] },
  });
  const r = await w.chain.call('a', 'p', { images: [{ data: PNG }] });
  assert.equal(r.success, true);
  assert.equal(r.servedBy, 'b');
  assert.deepEqual(w.calls.map((c) => c.id), ['a', 'b']);
  assert.deepEqual(w.sleeps, []);
  assert.equal(w.lines[0].attempts, 2);
});

test('without images an unsupported-input failure stops the chain like any non-fallback kind', async () => {
  const w = world({
    presets: { a: P({ fallbacks: ['b'] }), b: P() },
    replies: { a: [{ success: false, errorCode: 'unsupported-input', error: 'no' }], b: [ok()] },
  });
  const r = await w.chain.call('a', 'p', {});
  assert.equal(r.kind, 'unsupported-input');
  assert.deepEqual(w.calls.map((c) => c.id), ['a']);
});

test('fallback: false (preset Test) with images on a blind preset fails without contacting it', async () => {
  const w = world({ presets: { blind: BLIND({ fallbacks: ['eyes'] }), eyes: SEEING() }, replies: { blind: [ok()], eyes: [ok()] } });
  const r = await w.chain.call('blind', 'p', { images: [{ data: PNG }] }, { fallback: false });
  assert.equal(r.kind, 'unsupported-input');
  assert.equal(w.calls.length, 0);
});
