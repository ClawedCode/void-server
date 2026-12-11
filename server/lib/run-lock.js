// File-based run locks for scheduled jobs: <dir>/<encoded job id>.lock holds { id, pid, startedAt }.
// A lock is created exclusively (O_EXCL), so two processes on one host never both start a job.
// A lock is stale, and is taken over, when its pid is dead (or is our own pid, left behind by an
// earlier process that had it), when it is older than the job's max runtime, or when it is corrupt.
const fs = require('fs');
const path = require('path');

const fsp = fs.promises;
const SUFFIX = '.lock';

const ignoreMissing = (err) => { if (err.code !== 'ENOENT') throw err; };

// True when a process with this pid exists (EPERM: it exists but belongs to another user).
const isPidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  // process.kill(pid, 0) only probes; it reports a missing process by throwing
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

const parseLock = (text) => {
  const lock = JSON.parse(text);
  return lock && Number.isInteger(lock.pid) && typeof lock.startedAt === 'string' ? lock : null;
};

function createRunLocks({ dir, pid = process.pid, now = Date.now, isPidAlive: alive = isPidAlive }) {
  const fileFor = (id) => path.join(dir, `${encodeURIComponent(id)}${SUFFIX}`);

  // The lock's contents, or null when it is missing, unreadable or corrupt
  const read = (file) => fsp.readFile(file, 'utf8').then(parseLock).catch(() => null);

  const create = (id) => fsp.writeFile(
    fileFor(id),
    JSON.stringify({ id, pid, startedAt: new Date(now()).toISOString() }),
    { flag: 'wx' }
  ).then(() => true, (err) => { if (err.code === 'EEXIST') return false; throw err; });

  const staleReason = (holder, maxRuntimeMs) => {
    if (!holder) return 'corrupt';
    if (holder.pid === pid || !alive(holder.pid)) return 'dead';
    if (now() - Date.parse(holder.startedAt) > maxRuntimeMs) return 'expired';
    return null;
  };

  /**
   * Resolves { ok: true } (with takenOver: { pid, startedAt, reason } when a stale lock was
   * replaced) or { ok: false, holder } while another live process holds the lock.
   */
  const acquire = async (id, { maxRuntimeMs }) => {
    await fsp.mkdir(dir, { recursive: true });
    if (await create(id)) return { ok: true };

    const holder = await read(fileFor(id));
    const reason = staleReason(holder, maxRuntimeMs);
    if (!reason) return { ok: false, holder };

    await fsp.unlink(fileFor(id)).catch(ignoreMissing);
    if (!(await create(id))) return { ok: false, holder: await read(fileFor(id)) };
    return { ok: true, takenOver: { pid: holder?.pid ?? null, startedAt: holder?.startedAt ?? null, reason } };
  };

  // Removes the lock only if this process still holds it.
  const release = async (id) => {
    const holder = await read(fileFor(id));
    if (holder?.pid === pid) await fsp.unlink(fileFor(id)).catch(ignoreMissing);
  };

  const remove = (id) => fsp.unlink(fileFor(id)).catch(ignoreMissing);

  // Every lock file as { id, pid, startedAt } (pid/startedAt null when corrupt).
  const list = async () => {
    const names = await fsp.readdir(dir).catch((err) => { ignoreMissing(err); return []; });
    const locks = await Promise.all(names.filter(name => name.endsWith(SUFFIX)).map(async (name) => {
      const holder = await read(path.join(dir, name));
      return { id: decodeURIComponent(name.slice(0, -SUFFIX.length)), pid: holder?.pid ?? null, startedAt: holder?.startedAt ?? null };
    }));
    return locks;
  };

  return { acquire, release, remove, list };
}

module.exports = { createRunLocks, isPidAlive };
