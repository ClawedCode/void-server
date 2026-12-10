// Sign-in terminal: a minimal PTY that runs ONLY a catalog package's fixed sign-in argv
// (e.g. `claude auth login`). It is not a shell and never starts anything after login exits.
// Terminal input/output is never logged: it can contain auth codes.
const os = require('os');
const { packageById } = require('./../services/ai/packages');
const { isLoopbackSocket } = require('./../middleware/access');

const MAX_INPUT_BYTES = 4096;
const IDLE_MS = 10 * 60 * 1000;
const COLS = [20, 400];
const ROWS = [5, 200];

// node-pty is an optionalDependency (native build may fail); a guarded require keeps the
// server booting and disables only this feature.
const lazyRequire = (name) => {
  try { return require(name); } catch (_) { return null; }
};

const clampInt = (v, [min, max]) => (Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : null);

const ptyEnv = () => ({
  HOME: process.env.HOME || os.homedir(),
  PATH: process.env.PATH || '',
  USER: process.env.USER || '',
  LANG: process.env.LANG || 'en_US.UTF-8',
  SHELL: process.env.SHELL || '',
  TERM: 'xterm-256color',
});

// First of command/aliases that is on PATH, or null.
const resolveCommand = (pkg, which) => {
  for (const name of [pkg.command, ...(pkg.aliases || [])]) {
    if (which(name)) return name;
  }
  return null;
};

function registerSigninTerminal(socket, opts = {}) {
  const ptyImpl = 'ptyImpl' in opts ? opts.ptyImpl : lazyRequire('node-pty');
  const isDocker = opts.isDocker || (() => require('./../services/version-service').isDocker());
  const which = opts.which || require('./../services/ai/software').defaultWhich;
  const idleMs = opts.idleMs || IDLE_MS;

  let term = null;
  let idleTimer = null;

  const drop = () => {
    clearTimeout(idleTimer);
    idleTimer = null;
    term = null;
  };
  const killTerm = () => {
    const t = term;
    drop();
    if (t) t.kill();
  };
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!term) return;
      socket.emit('terminal:output', '\r\nSign-in terminal closed after 10 minutes of inactivity.\r\n');
      killTerm();
      socket.emit('terminal:exit', { code: null });
    }, idleMs);
    if (idleTimer.unref) idleTimer.unref();
  };

  socket.on('terminal:open', (payload) => {
    const fail = (message) => socket.emit('terminal:error', { message });
    if (isDocker()) return fail('Not available in the Docker image');
    if (!isLoopbackSocket(socket)) return fail('Sign-in terminal is only available from the local machine');
    if (!ptyImpl) return fail('Terminal support is not available (node-pty is not installed)');
    if (term) return fail('A terminal is already open');
    const pkg = packageById(typeof payload?.packageId === 'string' ? payload.packageId : '');
    if (!pkg || !pkg.signIn) return fail('Unknown package');
    const command = resolveCommand(pkg, which);
    if (!command) return fail(`${pkg.label} is not installed`);

    const spawned = ptyImpl.spawn(command, [...pkg.signIn.args], {
      name: 'xterm-256color', cols: 80, rows: 24, cwd: os.homedir(), env: ptyEnv(),
    });
    term = spawned;
    spawned.onData((data) => { if (term === spawned) { touch(); socket.emit('terminal:output', data); } });
    spawned.onExit(({ exitCode }) => {
      if (term !== spawned) return;
      drop();
      socket.emit('terminal:exit', { code: exitCode });
    });
    touch();
    socket.emit('terminal:opened', { packageId: pkg.id });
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
    term.resize(cols, rows);
  });

  socket.on('terminal:close', killTerm);
  socket.on('disconnect', killTerm);
}

module.exports = { registerSigninTerminal, lazyRequire };
