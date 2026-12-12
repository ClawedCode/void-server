// Spawns a harness CLI headless as a pure text generator. Argv is built only from the
// catalog + preset-resolved args + model/effort flags + image input + prompt delivery, then re-checked.
// Images reach a CLI the way its catalog row says (harnesses.js `imageInput`): inline on stdin as stream-json, or as
// files staged in a fresh per-call directory (0700, files 0600) that is removed when the run ends, whatever the outcome.
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { StringDecoder } = require('string_decoder');
const { harnessById } = require('./harnesses');
const { materialize, resolveSecrets } = require('./materialize');
const { findUnsafeArgs } = require('./safety');

const { PROXY_VARS } = require('./constants');

const ENV_ALLOW = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TZ', ...PROXY_VARS]);
const ENV_ALLOW_WIN = new Set(['SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'PATHEXT', 'COMSPEC']);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;

// Combined stdout + stderr a harness may produce before it is killed (a runaway CLI must not exhaust memory).
const OUTPUT_LIMIT_BYTES = 50 * 1024 * 1024;

const tierModel = (preset, tier) => preset.models?.[tier] || preset.models?.medium || null;

// Allowlisted inherited env only: nothing from the parent's provider/credential config leaks in.
const baseEnv = (source = process.env) => Object.fromEntries(
  Object.entries(source).filter(([k]) => ENV_ALLOW.has(k) || k.startsWith('LC_')
    || (process.platform === 'win32' && ENV_ALLOW_WIN.has(k)))
);

const buildEnv = (preset, resolved, model) => {
  const inherited = baseEnv();
  const modelEnv = model ? Object.fromEntries(resolved.modelEnv.map((n) => [n, model])) : {};
  return { ...inherited, ...resolveSecrets(resolved, preset), ...modelEnv };
};

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

// Sets `flag value` in argv, replacing an existing value.
const setFlag = (args, flag, value) => {
  const at = args.indexOf(flag);
  if (at >= 0) args[at + 1] = value;
  else args.push(flag, value);
};

// One stream-json user message: base64 image blocks, then the prompt.
const streamJsonMessage = (prompt, images) => `${JSON.stringify({
  type: 'user',
  message: {
    role: 'user',
    content: [
      ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } })),
      { type: 'text', text: prompt },
    ],
  },
})}\n`;

// stream-json output -> { ok, text } from its final `result` line, or null when there is none. Other lines
// (progress events, plain-text notices) are ignored.
const parseStreamJsonResult = (stdout) => {
  const lines = String(stdout).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (const line of lines.reverse()) {
    let event = null;
    try { event = JSON.parse(line); } catch { continue; } // not every line is an event
    if (event?.type === 'result') return { ok: event.is_error !== true, text: String(event.result ?? '') };
  }
  return null;
};

// Pure. Throws on forbidden argv (checked on the FINAL argv).
// images: normalized images (ai/images.js); imagePaths: their staged files, for a 'file-flag' harness.
const buildInvocation = (preset, resolved, prompt, tier = 'medium', { harnessLookup = harnessById, images = [], imagePaths = [] } = {}) => {
  const harness = harnessLookup(resolved.harness);
  const model = tierModel(preset, tier);
  const args = [...resolved.args];
  if (model && !MODEL_ID.test(model)) throw new Error('Invalid model id');
  const imageInput = images.length ? harness.imageInput : null;
  if (images.length && !imageInput) throw new Error(`${harness.label} can't take images`);

  if (imageInput?.kind === 'stream-json') {
    for (const [flag, value] of Object.entries(imageInput.setFlags)) setFlag(args, flag, value);
    args.push(...imageInput.addArgs);
  } else if (imageInput?.kind === 'file-flag') {
    const fileArgs = imagePaths.flatMap((f) => (imageInput.joined ? [`${imageInput.flag}=${f}`] : [imageInput.flag, f]));
    args.splice(imageInput.insertAt ?? args.length, 0, ...fileArgs);
  }

  if (model && harness.modelFlag) {
    if (harness.effortFlag) {
      const m = EFFORT_SUFFIX.exec(model);
      if (m) args.push(harness.modelFlag, m[1], harness.effortFlag, m[2]);
      else args.push(harness.modelFlag, model);
    } else if (!args.includes(harness.modelFlag)) {
      args.push(harness.modelFlag, model);
    }
  }

  let stdin = null;
  if (harness.promptDelivery === 'argValue') {
    args.push(`${harness.printFlag}=${prompt}`);
  } else {
    stdin = imageInput?.kind === 'stream-json' ? streamJsonMessage(prompt, images) : prompt;
    if (harness.stdinMarker) args.push(harness.stdinMarker);
  }

  const unsafe = findUnsafeArgs(args);
  if (unsafe.length) {
    const shown = unsafe.map((a) => String(a).slice(0, 40)).join(' ');
    throw new Error(`Refused to run: forbidden argument ${shown}`);
  }

  const env = buildEnv(preset, resolved, model);
  const hasNul = (v) => typeof v === 'string' && v.includes('\0');
  if (args.some(hasNul) || Object.entries(env).some(([k, v]) => hasNul(k) || hasNul(v))) {
    throw new Error('Refused to run: argument contains a NUL byte');
  }

  const outputFormat = imageInput?.kind === 'stream-json' ? 'stream-json' : 'text';
  return { command: resolved.command, args, env, stdin, cwd: resolved.cwd, outputFormat };
};

// Writes the images into a fresh 0700 directory under root as image-<n>.<ext> (0600).
// -> { dir, paths, remove() } | { error }. A partial staging is removed before returning the error.
const stageImages = (images, root) => {
  let dir = null;
  const remove = () => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); };
  try {
    dir = fs.mkdtempSync(path.join(root, 'void-ai-images-'));
    fs.chmodSync(dir, 0o700);
    const paths = images.map((img, i) => {
      const file = path.join(dir, `image-${i + 1}.${EXTENSIONS[img.mimeType] || 'img'}`);
      fs.writeFileSync(file, img.data, { mode: 0o600, flag: 'wx' });
      return file;
    });
    return { dir, paths, remove };
  } catch (e) {
    remove();
    return { error: `Cannot stage images: ${e.message}` };
  }
};

const killTree = (child, killGroup) => {
  if (process.platform !== 'win32' && child.pid) {
    try { killGroup(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
  }
  child.kill('SIGKILL');
};

// opts.cwd runs the harness in that existing directory instead of its isolated one (the args stay the catalog's),
// opts.onOutput(text, 'stdout' | 'stderr') sees output as it arrives, and aborting opts.signal kills the run
// (errorCode 'cancelled'). Results of a run that exited carry its exitCode.
const runHarness = (preset, prompt, opts = {}) => {
  const {
    tier = 'medium',
    timeoutMs = preset.timeout,
    spawnImpl = childProcess.spawn,
    killGroup = process.kill.bind(process),
    runtimes = {},
    maxOutputBytes = OUTPUT_LIMIT_BYTES,
    images = [],
    stageRoot = os.tmpdir(),
    cwd = null,
    onOutput = null,
    signal = null,
  } = opts;
  const model = tierModel(preset, tier);
  const start = Date.now();
  let staged = null;
  // Every result passes through here, so staged images never outlive the run.
  const done = (r) => {
    staged?.remove();
    staged = null;
    return { model, duration: Date.now() - start, ...r };
  };

  const cancelled = { success: false, errorCode: 'cancelled', error: 'Cancelled' };
  if (signal?.aborted) return Promise.resolve(done(cancelled));
  const m = materialize(preset, { runtimes });
  if (!m.ok) return Promise.resolve(done({ success: false, error: m.error }));

  const harness = harnessById(m.resolved.harness);
  if (images.length && !harness.imageInput) {
    return Promise.resolve(done({
      success: false,
      errorCode: 'unsupported-input',
      error: `${harness.label} can't take images; use a preset with vision`,
    }));
  }
  if (images.length && harness.imageInput.kind === 'file-flag') {
    const result = stageImages(images, stageRoot);
    if (result.error) return Promise.resolve(done({ success: false, error: result.error }));
    staged = result;
  }

  let inv;
  try {
    inv = buildInvocation(preset, m.resolved, prompt, tier, { images, imagePaths: staged?.paths });
  } catch (e) {
    return Promise.resolve(done({ success: false, error: e.message }));
  }
  if (cwd && !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    return Promise.resolve(done({ success: false, error: 'The working directory does not exist' }));
  }
  if (cwd) inv.cwd = cwd;
  else if (inv.cwd) {
    try { fs.mkdirSync(inv.cwd, { recursive: true }); } catch (e) {
      return Promise.resolve(done({ success: false, error: `Cannot prepare working directory: ${e.message}` }));
    }
  }
  const limit = timeoutMs || harnessById(m.resolved.harness)?.defaultTimeoutMs || 120000;

  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let outputBytes = 0;
    let timedOut = false;
    let settled = false;
    let timer = null;
    let onAbort = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(done(r));
    };

    let child;
    try {
      child = spawnImpl(inv.command, inv.args, {
        cwd: inv.cwd || undefined,
        env: inv.env,
        detached: true,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return finish({ success: false, error: `Failed to start ${inv.command}: ${e.message}` });
    }
    timer = setTimeout(() => {
      timedOut = true;
      child.stdin?.end();
      killTree(child, killGroup);
      finish({ success: false, errorCode: 'timeout', error: `Harness timed out after ${limit}ms` });
    }, limit);
    onAbort = () => {
      timedOut = true; // the close that follows the kill is not a result
      child.stdin?.end();
      killTree(child, killGroup);
      finish(cancelled);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    // Chunks are kept as Buffers and decoded once, so a multibyte character split across chunks survives
    // (onOutput gets them through a per-stream decoder for the same reason).
    const collect = (into, stream) => {
      const decoder = onOutput ? new StringDecoder('utf8') : null;
      return (d) => {
        if (settled) return;
        const chunk = Buffer.isBuffer(d) ? d : Buffer.from(String(d));
        outputBytes += chunk.length;
        if (outputBytes > maxOutputBytes) {
          timedOut = true; // the close that follows the kill is not a result
          child.stdin?.end();
          killTree(child, killGroup);
          const mib = Math.round(maxOutputBytes / (1024 * 1024));
          return finish({
            success: false,
            errorCode: 'output-limit',
            error: `Harness output exceeded ${mib >= 1 ? `${mib} MiB` : `${maxOutputBytes} bytes`}; the process was stopped (output-limit)`,
          });
        }
        into.push(chunk);
        const text = decoder?.write(chunk);
        if (text) onOutput(text, stream);
      };
    };
    child.stdout?.on('data', collect(out, 'stdout'));
    child.stderr?.on('data', collect(err, 'stderr'));
    const text = (chunks) => Buffer.concat(chunks).toString('utf8');
    child.stdin?.on('error', () => {});
    child.on('error', (e) => finish({ success: false, error: `Failed to start ${inv.command}: ${e.message}` }));
    child.on('close', (code) => {
      if (timedOut) return;
      const exited = (r) => finish({ ...r, exitCode: code });
      const streamed = inv.outputFormat === 'stream-json' ? parseStreamJsonResult(text(out)) : null;
      if (streamed) {
        if (!streamed.ok) return exited({ success: false, error: (streamed.text.trim() || `Exited with code ${code}`).slice(0, 2000) });
        return exited({ success: true, content: streamed.text.trim() });
      }
      if (code !== 0) return exited({ success: false, error: (text(err).trim() || `Exited with code ${code}`).slice(0, 2000) });
      if (inv.outputFormat === 'stream-json') return exited({ success: false, error: 'The CLI returned no result' });
      exited({ success: true, content: text(out).trim() });
    });

    if (inv.stdin != null) child.stdin?.write(inv.stdin);
    child.stdin?.end();
  });
};

module.exports = { buildInvocation, runHarness, parseStreamJsonResult, tierModel, baseEnv, OUTPUT_LIMIT_BYTES };
