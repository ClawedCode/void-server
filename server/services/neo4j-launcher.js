/**
 * Neo4j Launcher
 *
 * One-click "start Neo4j" for the memory system. Picks the right strategy for
 * the host (Docker Compose, an existing Docker container, or a Homebrew/native
 * install), waits for Bolt to accept connections, and reconnects the running
 * Neo4j service in-process so no void-server restart is needed.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { getNeo4jService } = require('./neo4j-service');

const ROOT_DIR = path.resolve(__dirname, '../..');
const COMPOSE_FILE = path.join(ROOT_DIR, 'docker-compose.yml');
const COMPOSE_CONTAINER = 'void-neo4j';
// Legacy name from the manual `docker run` instructions in docs/CHAT.md
const CONTAINER_CANDIDATES = [COMPOSE_CONTAINER, 'neo4j-void'];

const DOCKER_DAEMON_WAIT_MS = 90000;
const NEO4J_READY_WAIT_MS = 120000;
const POLL_INTERVAL_MS = 2000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Run a command without a shell. Never rejects: resolves { ok, stdout, stderr }.
 */
function run(cmd, args, timeout = 120000) {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd: ROOT_DIR, timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        missing: err?.code === 'ENOENT',
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim()
      });
    });
  });
}

async function dockerDaemonUp() {
  const res = await run('docker', ['info', '--format', '{{.ServerVersion}}'], 15000);
  return res.ok;
}

/**
 * Make sure the Docker daemon is reachable, launching Docker Desktop on macOS if needed.
 * Returns { ok, missing, error }.
 */
async function ensureDockerDaemon() {
  const probe = await run('docker', ['--version'], 10000);
  if (probe.missing) return { ok: false, missing: true };
  if (await dockerDaemonUp()) return { ok: true };

  if (process.platform !== 'darwin') {
    return { ok: false, error: 'Docker is installed but not running. Start Docker and try again.' };
  }

  console.log('🐳 Docker daemon not running - launching Docker Desktop');
  await run('open', ['-a', 'Docker'], 10000);

  const deadline = Date.now() + DOCKER_DAEMON_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    if (await dockerDaemonUp()) {
      console.log('🐳 Docker Desktop is up');
      return { ok: true };
    }
  }
  return { ok: false, error: 'Docker Desktop did not start within 90 seconds.' };
}

/**
 * Returns the container's state (running, restarting, exited, ...) or null if it doesn't exist.
 */
async function containerState(name) {
  const res = await run('docker', ['inspect', '--format', '{{.State.Status}}', name], 10000);
  return res.ok ? res.stdout : null;
}

async function findExistingContainer() {
  for (const name of CONTAINER_CANDIDATES) {
    const state = await containerState(name);
    if (state) return { name, state };
  }
  return null;
}

/**
 * Pull the most relevant error out of a crashed container's logs and suggest a fix.
 */
async function diagnoseContainer(name) {
  const logs = await run('docker', ['logs', '--tail', '60', name], 15000);
  const lines = `${logs.stdout}\n${logs.stderr}`.split('\n').filter(Boolean);
  const errorLine = [...lines].reverse().find(line => /\bERROR\b/.test(line));
  const reason = (errorLine || lines[lines.length - 1] || 'Container exited unexpectedly')
    .replace(/^\S+ \S+ ERROR\s+/, '');

  let hint = `Check "docker logs ${name}" for details.`;
  if (/exceeds physical memory/i.test(reason)) {
    const info = await run('docker', ['info', '--format', '{{.MemTotal}}'], 10000);
    const totalMiB = Math.round(Number(info.stdout) / 1024 / 1024);
    const available = totalMiB ? ` (Docker has ${totalMiB} MiB)` : '';
    hint = `Neo4j's memory settings are larger than Docker's memory${available}. Raise Docker Desktop's memory limit (Settings → Resources), or lower NEO4J_HEAP_MAX_SIZE / NEO4J_PAGECACHE_SIZE in .env, then click Start again.`;
  }
  return { reason, hint };
}

/**
 * Start Neo4j via Docker. Returns { ok, method, container, error }.
 */
async function startWithDocker(existing) {
  // Compose handles create, start, and recreate-on-config-change in one step
  const useCompose = fs.existsSync(COMPOSE_FILE) && (!existing || existing.name === COMPOSE_CONTAINER);

  if (useCompose) {
    console.log('🐳 Starting Neo4j via docker compose');
    const res = await run('docker', ['compose', 'up', '-d', 'neo4j'], 300000);
    if (res.ok) return { ok: true, method: 'docker compose', container: COMPOSE_CONTAINER };
    if (!existing) {
      return { ok: false, error: res.stderr || 'docker compose up failed' };
    }
    console.log(`⚠️ docker compose failed, falling back to docker start: ${res.stderr}`);
  }

  console.log(`🐳 Starting Neo4j container ${existing.name}`);
  const res = await run('docker', ['start', existing.name], 60000);
  if (!res.ok) return { ok: false, error: res.stderr || `docker start ${existing.name} failed` };
  return { ok: true, method: 'docker start', container: existing.name };
}

async function startNative() {
  console.log('🍺 Starting native Neo4j');
  const res = await run('neo4j', ['start'], 60000);
  if (res.missing) return { ok: false, missing: true };
  // "already running" exits non-zero on some versions; readiness polling decides
  if (!res.ok && !/already running/i.test(`${res.stdout} ${res.stderr}`)) {
    return { ok: false, error: res.stderr || res.stdout || 'neo4j start failed' };
  }
  return { ok: true, method: 'neo4j start' };
}

/**
 * Poll until Bolt accepts connections, bailing early if the container crashes.
 */
async function waitForNeo4j(container) {
  const neo4j = getNeo4jService();
  const deadline = Date.now() + NEO4J_READY_WAIT_MS;

  while (Date.now() < deadline) {
    const result = await neo4j.tryConnect();
    if (result.connected) return { ok: true };

    if (container) {
      const state = await containerState(container);
      if (state === 'restarting' || state === 'exited' || state === 'dead') {
        const { reason, hint } = await diagnoseContainer(container);
        return { ok: false, error: `Neo4j container crashed: ${reason}`, hint };
      }
    }
    await sleep(POLL_INTERVAL_MS);
  }

  return {
    ok: false,
    error: 'Neo4j did not accept connections within 2 minutes.',
    hint: container ? `Check "docker logs ${container}" for details.` : 'Check the Neo4j logs for details.'
  };
}

async function launch() {
  const neo4j = getNeo4jService();
  if ((await neo4j.getFullStatus()).connected) {
    return { success: true, alreadyRunning: true, message: 'Neo4j is already running' };
  }

  const docker = await ensureDockerDaemon();
  const existing = docker.ok ? await findExistingContainer() : null;
  const useDocker = docker.ok && (existing || fs.existsSync(COMPOSE_FILE));
  const started = useDocker ? await startWithDocker(existing) : await startNative();

  if (started.missing) {
    return {
      success: false,
      error: docker.missing
        ? 'Neither Docker nor a native Neo4j install was found.'
        : docker.error || 'Docker is not available and Neo4j is not installed natively.',
      hint: 'Install Docker Desktop and run "docker compose up -d", or install Neo4j (see docs/CHAT.md).'
    };
  }

  if (!started.ok) {
    return { success: false, method: started.method, error: started.error };
  }

  console.log(`⏳ Waiting for Neo4j to accept connections (${started.method})`);
  const ready = await waitForNeo4j(started.container);
  if (!ready.ok) {
    console.log(`❌ Neo4j failed to start: ${ready.error}`);
    return { success: false, method: started.method, error: ready.error, hint: ready.hint };
  }

  console.log(`✅ Neo4j started via ${started.method}`);
  return { success: true, method: started.method, message: `Neo4j started via ${started.method}` };
}

// Share a single in-flight launch between concurrent callers (double-clicks, multiple tabs)
let inFlight = null;

async function startNeo4j() {
  if (!inFlight) {
    inFlight = launch().finally(() => {
      inFlight = null;
    });
  }
  const result = await inFlight;
  return { ...result, status: getNeo4jService().getStatus() };
}

module.exports = { startNeo4j };
