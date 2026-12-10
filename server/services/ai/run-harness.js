// Spawns a harness CLI headless as a pure text generator. Argv is built only from the
// catalog + preset-resolved args + model/effort flags + prompt delivery, then re-checked.
const fs = require('fs');
const childProcess = require('child_process');
const { harnessById } = require('./harnesses');
const { materialize, resolveSecrets } = require('./materialize');
const { findUnsafeArgs } = require('./safety');

const STRIPPED_ENV = /^(ANTHROPIC_|OPENAI_|GEMINI_|GOOGLE_API)/;
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;

const tierModel = (preset, tier) => preset.models?.[tier] || preset.models?.medium || null;

const buildEnv = (preset, resolved, model) => {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !STRIPPED_ENV.test(k))
  );
  const modelEnv = model ? Object.fromEntries(resolved.modelEnv.map((n) => [n, model])) : {};
  return { ...inherited, ...resolveSecrets(resolved, preset), ...modelEnv };
};

// Pure. Throws on forbidden argv (checked on the FINAL argv).
const buildInvocation = (preset, resolved, prompt, tier = 'medium', { harnessLookup = harnessById } = {}) => {
  const harness = harnessLookup(resolved.harness);
  const model = tierModel(preset, tier);
  const args = [...resolved.args];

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
  if (unsafe.length) throw new Error(`Refused to run: forbidden argument ${unsafe.join(' ')}`);

  return { command: resolved.command, args, env: buildEnv(preset, resolved, model), stdin, cwd: resolved.cwd };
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
  if (inv.cwd) fs.mkdirSync(inv.cwd, { recursive: true });
  const limit = timeoutMs || harnessById(m.resolved.harness)?.defaultTimeoutMs || 120000;

  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(done(r));
    };

    const child = spawnImpl(inv.command, inv.args, {
      cwd: inv.cwd || undefined,
      env: inv.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    timer = setTimeout(() => {
      timedOut = true;
      child.stdin?.end();
      killTree(child, killGroup);
      finish({ success: false, error: `Harness timed out after ${limit}ms` });
    }, limit);

    child.stdout?.on('data', (d) => { out += d; });
    child.stderr?.on('data', (d) => { err += d; });
    child.stdin?.on('error', () => {});
    child.on('error', (e) => finish({ success: false, error: `Failed to start ${inv.command}: ${e.message}` }));
    child.on('close', (code) => {
      if (timedOut) return;
      if (code !== 0) return finish({ success: false, error: (err.trim() || `Exited with code ${code}`).slice(0, 2000) });
      finish({ success: true, content: out.trim() });
    });

    if (inv.stdin != null) child.stdin?.write(inv.stdin);
    child.stdin?.end();
  });
};

module.exports = { buildInvocation, runHarness, tierModel };
