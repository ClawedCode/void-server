// Spawns a harness CLI headless as a pure text generator. Argv is built only from the
// catalog + preset-resolved args + model/effort flags + prompt delivery, then re-checked.
const fs = require('fs');
const childProcess = require('child_process');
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

// Pure. Throws on forbidden argv (checked on the FINAL argv).
const buildInvocation = (preset, resolved, prompt, tier = 'medium', { harnessLookup = harnessById } = {}) => {
  const harness = harnessLookup(resolved.harness);
  const model = tierModel(preset, tier);
  const args = [...resolved.args];
  if (model && !MODEL_ID.test(model)) throw new Error('Invalid model id');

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
    stdin = prompt;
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

  return { command: resolved.command, args, env, stdin, cwd: resolved.cwd };
};

const killTree = (child, killGroup) => {
  if (process.platform !== 'win32' && child.pid) {
    try { killGroup(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
  }
  child.kill('SIGKILL');
};

const runHarness = (preset, prompt, opts = {}) => {
  const {
    tier = 'medium',
    timeoutMs = preset.timeout,
    spawnImpl = childProcess.spawn,
    killGroup = process.kill.bind(process),
    runtimes = {},
    maxOutputBytes = OUTPUT_LIMIT_BYTES,
  } = opts;
  const model = tierModel(preset, tier);
  const start = Date.now();
  const done = (r) => ({ model, duration: Date.now() - start, ...r });

  const m = materialize(preset, { runtimes });
  if (!m.ok) return Promise.resolve(done({ success: false, error: m.error }));

  let inv;
  try {
    inv = buildInvocation(preset, m.resolved, prompt, tier);
  } catch (e) {
    return Promise.resolve(done({ success: false, error: e.message }));
  }
  if (inv.cwd) {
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
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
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

    // Chunks are kept as Buffers and decoded once, so a multibyte character split across chunks survives.
    const collect = (into) => (d) => {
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
    };
    child.stdout?.on('data', collect(out));
    child.stderr?.on('data', collect(err));
    const text = (chunks) => Buffer.concat(chunks).toString('utf8');
    child.stdin?.on('error', () => {});
    child.on('error', (e) => finish({ success: false, error: `Failed to start ${inv.command}: ${e.message}` }));
    child.on('close', (code) => {
      if (timedOut) return;
      if (code !== 0) return finish({ success: false, error: (text(err).trim() || `Exited with code ${code}`).slice(0, 2000) });
      finish({ success: true, content: text(out).trim() });
    });

    if (inv.stdin != null) child.stdin?.write(inv.stdin);
    child.stdin?.end();
  });
};

module.exports = { buildInvocation, runHarness, tierModel, baseEnv, OUTPUT_LIMIT_BYTES };
