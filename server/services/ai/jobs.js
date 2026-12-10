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

async function runJob(res, req, name, run) {
  if (running) {
    res.status(409).json({ success: false, code: 'JOB_BUSY', running });
    return false;
  }
  running = name;
  const controller = new AbortController();
  const onClose = () => controller.abort();
  req.on('close', onClose);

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
    req.off?.('close', onClose);
    res.end();
  }
  return true;
}

// Never rejects. Resolves { code } (-1 when it could not start).
function runStreaming(command, args, { emit = () => {}, signal, env = installerEnv() } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { detached: true, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      emit(`Failed to start: ${err.message}`);
      return resolve({ code: -1 });
    }

    const onAbort = () => {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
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
