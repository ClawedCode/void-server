// Images through CLI harnesses: how each CLI is handed them, per-call staging and its cleanup.
// Spawns are faked; no CLI is ever run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('node:events');
const { buildInvocation, runHarness, parseStreamJsonResult } = require('./run-harness');
const { materialize } = require('./materialize');
const { normalizeImages } = require('./images');
const HarnessProvider = require('../providers/harness-provider');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const IMAGES = normalizeImages([{ data: PNG }, { data: JPEG }]).images;

const preset = (harness, backend, models = {}, extra = {}) => ({ harness, backend, models, apiKey: '', ...extra });
const resolvedOf = (p) => materialize(p, { runtimes: {}, env: {} }).resolved;

// A fake child that records stdin and, on a tick, emits the scripted output and exit code.
const fakeChild = ({ stdout = '', stderr = '', code = 0, hang = false, onStart } = {}) => {
  const c = new EventEmitter();
  c.pid = 99999999;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.written = '';
  c.stdin = { write(d) { c.written += d; }, on() {}, end() { c.stdin.ended = true; } };
  c.kills = [];
  c.kill = (s) => { c.kills.push(s); c.emit('close', null); };
  if (!hang) {
    setImmediate(() => {
      onStart?.(c);
      c.stdout.emit('data', stdout);
      c.stderr.emit('data', stderr);
      c.emit('close', code);
    });
  }
  return c;
};

const stageRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'void-harness-images-test-'));
const entries = (dir) => fs.readdirSync(dir);

// --- Claude Code: inline on stdin as stream-json -------------------------------------------------------------

test('claude with images: stream-json in and out, --verbose, tools still off, one NDJSON user message on stdin', () => {
  const p = preset('claude', 'claude-subscription', { medium: 'sonnet-x' });
  const i = buildInvocation(p, resolvedOf(p), 'What is this?', 'medium', { images: IMAGES });
  const flag = (name) => i.args[i.args.indexOf(name) + 1];
  assert.equal(flag('--input-format'), 'stream-json');
  assert.equal(flag('--output-format'), 'stream-json');
  assert.equal(i.args.filter((a) => a === '--output-format').length, 1);
  assert.ok(i.args.includes('--verbose'));
  assert.equal(flag('--tools'), '');
  assert.equal(i.outputFormat, 'stream-json');
  assert.ok(i.stdin.endsWith('\n'));
  assert.deepEqual(JSON.parse(i.stdin), {
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: JPEG.toString('base64') } },
        { type: 'text', text: 'What is this?' },
      ],
    },
  });
});

test('claude without images is unchanged: text in, text out, prompt as raw stdin', () => {
  const p = preset('claude', 'claude-subscription');
  const i = buildInvocation(p, resolvedOf(p), 'hi', 'medium', { images: [] });
  assert.equal(i.args[i.args.indexOf('--output-format') + 1], 'text');
  assert.ok(!i.args.includes('--input-format'));
  assert.ok(!i.args.includes('--verbose'));
  assert.equal(i.stdin, 'hi');
  assert.equal(i.outputFormat, 'text');
});

test('parseStreamJsonResult takes the result line and tolerates other lines', () => {
  const out = [
    '{"type":"system","subtype":"init"}',
    '[some-cli-notice] not json',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"partial"}]}}',
    '{"type":"result","subtype":"success","is_error":false,"result":"A cat on a mat."}',
    '',
  ].join('\n');
  assert.deepEqual(parseStreamJsonResult(out), { ok: true, text: 'A cat on a mat.' });
  assert.deepEqual(parseStreamJsonResult('{"type":"result","is_error":true,"result":"Invalid API key"}'), { ok: false, text: 'Invalid API key' });
  assert.equal(parseStreamJsonResult('no result here\n{"type":"system"}'), null);
});

test('runHarness claude with images returns the result text and stages no files', async () => {
  const root = stageRoot();
  let seen;
  const r = await runHarness(preset('claude', 'claude-subscription'), 'What is this?', {
    images: IMAGES, stageRoot: root, timeoutMs: 1000,
    spawnImpl: (cmd, args) => {
      seen = fakeChild({ stdout: '{"type":"system"}\n{"type":"result","is_error":false,"result":" A cat. "}\n' });
      seen.args = args;
      return seen;
    },
  });
  assert.equal(r.success, true);
  assert.equal(r.content, 'A cat.');
  assert.match(seen.written, /"type":"image"/);
  assert.deepEqual(entries(root), []);
});

test('runHarness claude stream-json error result is a failure carrying its text', async () => {
  const r = await runHarness(preset('claude', 'claude-subscription'), 'x', {
    images: IMAGES, timeoutMs: 1000,
    spawnImpl: () => fakeChild({ stdout: '{"type":"result","is_error":true,"result":"Not logged in · Please run /login"}\n', code: 1 }),
  });
  assert.equal(r.success, false);
  assert.match(r.error, /Not logged in/);
});

// --- Codex and OpenCode: staged files --------------------------------------------------------------------------

test('codex with images: files staged 0700/0600, --image=<file> right after exec, "-" still last, dir removed', async () => {
  const root = stageRoot();
  let during;
  const r = await runHarness(preset('codex', 'codex-subscription', { medium: 'gpt-x' }), 'describe', {
    images: IMAGES, stageRoot: root, timeoutMs: 1000,
    spawnImpl: (cmd, args) => fakeChild({
      stdout: 'a cat',
      onStart: (c) => {
        const files = args.filter((a) => a.startsWith('--image=')).map((a) => a.slice('--image='.length));
        const dir = path.dirname(files[0]);
        during = {
          args, files, dir, stdin: c.written,
          dirMode: fs.statSync(dir).mode & 0o777,
          fileModes: files.map((f) => fs.statSync(f).mode & 0o777),
          contents: files.map((f) => fs.readFileSync(f)),
        };
      },
    }),
  });
  assert.equal(r.success, true);
  assert.equal(during.args[0], 'exec');
  assert.ok(during.args[1].startsWith('--image='));
  assert.ok(during.args[2].startsWith('--image='));
  assert.ok(during.args[3].startsWith('--'), 'a flag follows the images');
  assert.equal(during.args[during.args.length - 1], '-');
  assert.equal(during.stdin, 'describe');
  assert.equal(path.dirname(during.dir), root, 'one fresh directory per call under the staging root');
  assert.deepEqual(during.files.map((f) => path.basename(f)), ['image-1.png', 'image-2.jpg']);
  if (process.platform !== 'win32') {
    assert.equal(during.dirMode, 0o700);
    assert.deepEqual(during.fileModes, [0o600, 0o600]);
  }
  assert.deepEqual(during.contents, [PNG, JPEG]);
  assert.equal(fs.existsSync(during.dir), false);
  assert.deepEqual(entries(root), []);
});

test('opencode with images: one --file <path> pair per image, prompt on stdin, cleaned up', async () => {
  const root = stageRoot();
  let seen;
  const r = await runHarness(preset('opencode', 'opencode-account', { medium: 'prov/model' }), 'describe', {
    images: IMAGES, stageRoot: root, timeoutMs: 1000,
    spawnImpl: (cmd, args) => fakeChild({ stdout: 'a cat', onStart: (c) => { seen = { cmd, args, stdin: c.written, exists: args.filter((a, i) => args[i - 1] === '--file').map((f) => fs.existsSync(f)) }; } }),
  });
  assert.equal(r.success, true);
  assert.equal(seen.cmd, 'opencode');
  assert.deepEqual(seen.args.slice(0, 7), ['run', '--standalone', '--agent', 'plan', '--archived', '--format', 'default']);
  const files = seen.args.filter((a, i) => seen.args[i - 1] === '--file');
  assert.equal(files.length, 2);
  assert.deepEqual(seen.exists, [true, true]);
  assert.deepEqual(seen.args.slice(seen.args.indexOf('--model'), seen.args.indexOf('--model') + 2), ['--model', 'prov/model']);
  assert.equal(seen.stdin, 'describe');
  assert.ok(!seen.args.includes('describe'), 'the prompt is never an argument');
  assert.deepEqual(entries(root), []);
});

test('staged images are removed when the CLI fails, times out, or cannot start', async () => {
  const root = stageRoot();
  const p = preset('codex', 'codex-subscription');
  const failed = await runHarness(p, 'x', { images: IMAGES, stageRoot: root, timeoutMs: 1000, spawnImpl: () => fakeChild({ stderr: 'boom', code: 2 }) });
  assert.equal(failed.success, false);
  assert.deepEqual(entries(root), []);

  const timedOut = await runHarness(p, 'x', {
    images: IMAGES, stageRoot: root, timeoutMs: 20, killGroup: () => {}, spawnImpl: () => fakeChild({ hang: true }),
  });
  assert.equal(timedOut.errorCode, 'timeout');
  assert.deepEqual(entries(root), []);

  const thrown = await runHarness(p, 'x', { images: IMAGES, stageRoot: root, timeoutMs: 1000, spawnImpl: () => { throw new Error('ENOENT'); } });
  assert.match(thrown.error, /ENOENT/);
  assert.deepEqual(entries(root), []);

  const errored = await runHarness(p, 'x', {
    images: IMAGES, stageRoot: root, timeoutMs: 1000,
    spawnImpl: () => { const c = fakeChild({ hang: true }); setImmediate(() => c.emit('error', new Error('EACCES'))); return c; },
  });
  assert.match(errored.error, /EACCES/);
  assert.deepEqual(entries(root), []);

  // A refused argv (bad model id) fails before spawning and leaves nothing behind either.
  let spawned = false;
  const refused = await runHarness(preset('codex', 'codex-subscription', { medium: 'a b' }), 'x', {
    images: IMAGES, stageRoot: root, timeoutMs: 1000, spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  assert.equal(refused.success, false);
  assert.equal(spawned, false);
  assert.deepEqual(entries(root), []);
});

test('a staging failure is reported without spawning', async () => {
  let spawned = false;
  const r = await runHarness(preset('codex', 'codex-subscription'), 'x', {
    images: IMAGES, stageRoot: path.join(os.tmpdir(), 'void-no-such-dir', 'deeper'), timeoutMs: 1000,
    spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  assert.equal(r.success, false);
  assert.match(r.error, /Cannot stage images/);
  assert.equal(spawned, false);
});

test('text-only codex and opencode calls stage nothing and keep their argv', async () => {
  const root = stageRoot();
  let args;
  await runHarness(preset('codex', 'codex-subscription'), 'x', { stageRoot: root, timeoutMs: 1000, spawnImpl: (c, a) => { args = a; return fakeChild(); } });
  assert.ok(!args.some((a) => a.startsWith('--image')));
  await runHarness(preset('opencode', 'opencode-account'), 'x', { stageRoot: root, timeoutMs: 1000, spawnImpl: (c, a) => { args = a; return fakeChild(); } });
  assert.ok(!args.includes('--file'));
  assert.deepEqual(entries(root), []);
});

// --- A harness that can't take images ---------------------------------------------------------------------------

test('antigravity with images fails as unsupported-input without staging or spawning', async () => {
  const root = stageRoot();
  let spawned = false;
  const r = await runHarness(preset('antigravity', 'antigravity-subscription'), 'x', {
    images: IMAGES, stageRoot: root, spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  assert.equal(r.success, false);
  assert.equal(r.errorCode, 'unsupported-input');
  assert.match(r.error, /Antigravity can't take images/);
  assert.equal(spawned, false);
  assert.deepEqual(entries(root), []);
});

// --- Provider wiring and model listing ---------------------------------------------------------------------------

test('HarnessProvider passes images through to the run', async () => {
  let args;
  const p = new HarnessProvider(preset('codex', 'codex-subscription'), {
    spawnImpl: (c, a) => { args = a; return fakeChild({ stdout: 'ok' }); },
  });
  const r = await p.generate('x', { images: IMAGES });
  assert.equal(r.success, true);
  assert.equal(args.filter((a) => a.startsWith('--image=')).length, 2);
});

test('HarnessProvider.getModels reads `opencode models` one id per line', async () => {
  const p = new HarnessProvider(preset('opencode', 'opencode-account'), {
    execFileImpl: (cmd, args, o, cb) => {
      assert.equal(cmd, 'opencode');
      assert.deepEqual(args, ['models', '--standalone']);
      cb(null, 'anthropic/claude-x\nopenai/gpt-y\n\n');
    },
  });
  const r = await p.getModels();
  assert.deepEqual(r.models.map((m) => m.model), ['anthropic/claude-x', 'openai/gpt-y']);
});
