// Sign-in terminal: a minimal PTY that runs ONLY a catalog package's fixed sign-in argv
// (e.g. `claude auth login`). It is not a shell and never starts anything after login exits.
// Terminal input/output is never logged: it can contain auth codes.
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { packageById } = require('./../services/ai/packages');
const { isLoopbackSocket } = require('../middleware/locality');

const MAX_INPUT_BYTES = 4096;
const IDLE_MS = 10 * 60 * 1000;
const MAX_SESSION_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 2000;
const PREFLIGHT_TIMEOUT_MS = 3000;
const PREFLIGHT_RE = /sign in|log ?in|login|authenticat/i;
const COLS = [20, 400];
const ROWS = [5, 200];

// node-pty is an optionalDependency (native build may fail); a guarded require keeps the
// server booting and disables only this feature.
const lazyRequire = (name) => {
  try { return require(name); } catch (_) { return null; }
};

// Resolved once; a missing module only disables the terminal.
const nodePty = lazyRequire('node-pty');
if (!nodePty) console.log('⚠️ node-pty unavailable — sign-in terminal disabled');

const clampInt = (v, [min, max]) => (Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : null);

const ptyEnv = () => ({
  HOME: process.env.HOME || os.homedir(),
  PATH: (process.env.PATH || '').split(path.delimiter).filter((d) => path.isAbsolute(d)).join(path.delimiter),
  USER: process.env.USER || '',
  LANG: process.env.LANG || 'en_US.UTF-8',
  SHELL: process.env.SHELL || '',
  TERM: 'xterm-256color',
});

const defaultExecFile = (file, args, o) => new Promise((resolve, reject) => {
  execFile(file, args, { ...o, windowsHide: true }, (err, stdout, stderr) => {
    if (err) return reject(err);
    resolve({ stdout: String(stdout), stderr: String(stderr) });
  });
});

// Absolute path of the first of command/aliases found on PATH, or null.
const resolveCommand = (pkg, which) => {
  for (const name of [pkg.command, ...(pkg.aliases || [])]) {
    const found = which(name);
    if (found) return path.resolve(found.path);
  }
  return null;
};

// The CLI must understand its sign-in subcommand; an old one could fall through to a full session.
const supportsSignIn = async (file, pkg, env, exec) => {
  const r = await exec(file, [...pkg.signIn.args, '--help'], { timeout: PREFLIGHT_TIMEOUT_MS, env }).catch(() => null);
  return !!r && PREFLIGHT_RE.test(`${r.stdout}\n${r.stderr}`);
};

function registerSigninTerminal(socket, opts = {}) {
  const ptyImpl = 'ptyImpl' in opts ? opts.ptyImpl : nodePty;
  const isDocker = opts.isDocker || (() => require('./../services/version-service').isDocker());
  const which = opts.which || require('./../services/ai/software').defaultWhich;
  const exec = opts.execFile || defaultExecFile;
  const idleMs = opts.idleMs || IDLE_MS;
  const maxMs = opts.maxMs || MAX_SESSION_MS;
  const killMs = opts.killMs || KILL_GRACE_MS;

  let term = null;
  let pending = false;
  let closed = false;
  let idleTimer = null;
  let maxTimer = null;
  let killTimer = null;

  const clearTimers = () => {
    clearTimeout(idleTimer);
    clearTimeout(maxTimer);
    idleTimer = null;
    maxTimer = null;
  };
  const drop = () => { clearTimers(); term = null; };
  // SIGHUP first, SIGKILL if the process has not exited after the grace period.
  const killTerm = () => {
    const t = term;
    drop();
    if (!t) return;
    t.kill('SIGHUP');
    killTimer = setTimeout(() => t.kill('SIGKILL'), killMs);
    if (killTimer.unref) killTimer.unref();
  };
  const expire = (notice) => {
    if (!term) return;
    socket.emit('terminal:output', notice);
    killTerm();
    socket.emit('terminal:exit', { code: null });
  };
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => expire('\r\nSign-in terminal closed after inactivity.\r\n'), idleMs);
    if (idleTimer.unref) idleTimer.unref();
  };

  const open = async (payload) => {
    const fail = (message) => socket.emit('terminal:error', { message });
    if (isDocker()) return fail('Not available in the Docker image');
    if (!isLoopbackSocket(socket)) return fail('Sign-in terminal is only available from the local machine');
    if (!ptyImpl) return fail('Terminal support is not available (node-pty is not installed)');
    if (term || pending) return fail('A terminal is already open');
    const pkg = packageById(typeof payload?.packageId === 'string' ? payload.packageId : '');
    if (!pkg || !pkg.signIn) return fail('Unknown package');
    const command = resolveCommand(pkg, which);
    if (!command) return fail(`${pkg.label} is not installed`);

    pending = true;
    const env = ptyEnv();
    const ok = await supportsSignIn(command, pkg, env, exec).finally(() => { pending = false; });
    if (closed) return;
    if (!ok) return fail(`${pkg.label} is too old to sign in here; update it in Software`);

    // spawn throws synchronously on a broken node-pty install; an unhandled throw here would crash the server.
    let spawned;
    try {
      spawned = ptyImpl.spawn(command, [...pkg.signIn.args], {
        name: 'xterm-256color', cols: 80, rows: 24, cwd: os.homedir(), env,
      });
    } catch (_) {
      return fail('Could not start the sign-in terminal');
    }
    term = spawned;
    spawned.onData((data) => { if (term === spawned) { touch(); socket.emit('terminal:output', data); } });
    spawned.onExit(({ exitCode }) => {
      clearTimeout(killTimer);
      if (term !== spawned) return;
      drop();
      socket.emit('terminal:exit', { code: exitCode });
    });
    touch();
    maxTimer = setTimeout(() => expire('\r\nSign-in terminal closed: session time limit reached.\r\n'), maxMs);
    if (maxTimer.unref) maxTimer.unref();
    socket.emit('terminal:opened', { packageId: pkg.id });
  };

  socket.on('terminal:open', (payload) => {
    open(payload).catch(() => socket.emit('terminal:error', { message: 'Could not start the sign-in terminal' }));
  });

  socket.on('terminal:input', (data) => {
    if (!term || typeof data !== 'string' || Buffer.byteLength(data) > MAX_INPUT_BYTES) return;
    touch();
    term.write(data);
  });

  socket.on('terminal:resize', (size) => {
    if (!term) return;
    const cols = clampInt(size?.cols, COLS);
    const rows = clampInt(size?.rows, ROWS);
    if (cols === null || rows === null) return;
    // resize throws if the pty has already gone away.
    try { term.resize(cols, rows); } catch (_) { /* ignore */ }
  });

  socket.on('terminal:close', killTerm);
  socket.on('disconnect', () => { closed = true; killTerm(); });
}

module.exports = { registerSigninTerminal, lazyRequire };
