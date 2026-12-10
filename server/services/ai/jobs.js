// Single-flight job runner with SSE streaming. Shared by software installs and runtime jobs.
const { spawn } = require('child_process');
const os = require('os');

let running = null;

const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy'];
const BASE_VARS = ['PATH', 'HOME', 'USER', 'LANG'];

const installerEnv = (source = process.env) => {
  const env = {};
  for (const key of [...BASE_VARS, ...PROXY_VARS]) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  return env;
};

const redactHome = (line, home = os.homedir()) => (home && home !== '/' ? line.split(home).join('~') : line);

const sendFrame = (res, frame) => {
  if (!res.writableEnded) res.write(`data: ${JSON.stringify(frame)}\n\n`);
};

const currentJob = () => running;

// `_req` is kept for call-site symmetry; cancellation follows the response (see below).
async function runJob(res, _req, name, run) {
  if (running) {
    res.status(409).json({ success: false, code: 'JOB_BUSY', running });
    return false;
  }
  running = name;
  const controller = new AbortController();
  // Watch the response, not the request: on Node >= 16 a request emits 'close' as soon as its body has been
  // consumed (express.json() already did that), which would abort every job at once.
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  res.on('close', onClose);

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const emit = (line) => sendFrame(res, { type: 'line', line: redactHome(String(line)) });
  try {
    await run(emit, controller.signal);
    sendFrame(res, { type: 'done' });
  } catch (err) {
    sendFrame(res, { type: 'error', error: redactHome(err?.message || String(err)) });
  } finally {
    running = null;
    res.off?.('close', onClose);
    res.end();
  }
  return true;
}

// Never rejects. Resolves { code } (-1 when it could not start).
function runStreaming(command, args, { emit = () => {}, signal, env = installerEnv(), cwd, spawnFn = spawn } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(command, args, { detached: true, windowsHide: true, env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      emit(`Failed to start: ${err.message}`);
      return resolve({ code: -1 });
    }

    let exited = false;
    child.on('exit', () => { exited = true; });
    const onAbort = () => {
      if (exited || !child.pid) return;
      // The group can vanish between our check and the kill (ESRCH); an abort listener must never throw.
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch { /* already gone */ }
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    const pipeLines = (stream) => {
      let buf = '';
      stream.on('data', (chunk) => {
        buf += chunk.toString();
        const parts = buf.split(/\r?\n/);
        buf = parts.pop();
        parts.filter((l) => l.length).forEach((l) => emit(l));
      });
      stream.on('end', () => { if (buf.length) emit(buf); });
    };
    pipeLines(child.stdout);
    pipeLines(child.stderr);

    child.on('error', (err) => {
      emit(`Failed to start: ${err.message}`);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code: -1 });
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ code: code ?? -1 });
    });
  });
}

const resetJobs = () => { running = null; };

module.exports = { runJob, runStreaming, installerEnv, redactHome, currentJob, resetJobs };
