/**
 * Full snapshots of the data directory.
 *
 *   <root>/<id>/                  id: UTC timestamp, e.g. 2026-12-10T02-00-00-000Z
 *     manifest.json               every file (path, size, mode, mtimeMs, sha256), totals, the Neo4j
 *                                 export taken with it, and the last verification
 *     data/...                    copy of data/ minus the excludes
 *     neo4j/<export file>         the Neo4j export taken with it (absent when Neo4j was down)
 *
 * - A snapshot is written as <root>/.partial-<id> and renamed when complete, so a crash never
 *   leaves something that looks like a valid snapshot. Only names matching the id format count.
 * - A file whose size, mtime and SHA-256 match the previous verified snapshot is hard-linked to it
 *   instead of copied; when linking fails (another filesystem) it is copied.
 * - Snapshots hold wallets, .owner-key and .secret-key: directories are 0700 and files 0600,
 *   chmod'ed explicitly so the umask cannot loosen them. The original modes are in the manifest
 *   and come back on restore.
 * - Symlinks in data/ are recorded as skipped and never followed.
 *
 * This module only touches the paths it is given; backup-service.js decides where they are.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { HttpError } = require('../lib/http-error');
const { assertSafeId, isSafeId, resolveInside } = require('../lib/safe-path');
const { readJson, writeJsonAtomic } = require('../lib/atomic-json');
const { version: APP_VERSION } = require('../../package.json');

const fsp = fs.promises;
const FORMAT = 1;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MANIFEST = 'manifest.json';
const PARTIAL_PREFIX = '.partial-';
const ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const EXPORT_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,200}$/;
const MAX_REPORTED = 20;

// Left out of every snapshot. A pattern with a slash before its end is anchored at the data root,
// otherwise it matches the name at any depth; a trailing slash matches directories only; * and ?
// match within one path segment.
const DEFAULT_EXCLUDES = [
  // Logs
  'logs/', '*.log',
  // Caches
  'cache/', '.cache/',
  // Temp files
  'tmp/', 'temp/', '*.tmp', '*.swp', '.DS_Store',
  // Dependencies (plugins reinstall them)
  'node_modules/',
  // Previous backups and snapshots
  '/backups/',
  // Run-time locks
  '/scheduler/locks/', '/migrations/.lock',
  // Service stores: Neo4j and IPFS data dirs, local model weights
  '/neo4j/', '/ipfs/temp/', '/ipfs/blocks/', '/ipfs/datastore/', '/models/models/',
  // Browser profile caches and lock links
  'Cache/', 'Code Cache/', 'GPUCache/', 'ShaderCache/', 'GrShaderCache/', 'GraphiteDawnCache/', 'DawnCache/', 'CacheStorage/', 'component_crx_cache/', 'Singleton*'
];

// Backed up, but never rewritten or deleted by a restore: the audit log is append-only.
const RESTORE_PRESERVES = ['/audit/'];

// Published records, canon documents and plugin statements (ADR 0023) are append-only too, but a restore must
// still bring them to a machine that lacks them: files missing on disk are added, files on disk are never
// overwritten or deleted, and each log gains the snapshot's lines it does not have.
const RECORDS_DIR = 'federation/records/';
const CANONS_DIR = 'federation/canons/';
const APPEND_ONLY_DIRS = [RECORDS_DIR, CANONS_DIR, 'federation/plugin-statements/'];
// Append-only logs whose missing lines a restore appends: the record log, the burn ledger, the canon log and the
// plugin statement log
const MERGED_LOGS = new Set([`${RECORDS_DIR}log.jsonl`, `${RECORDS_DIR}burns.jsonl`, `${CANONS_DIR}log.jsonl`, 'federation/plugin-statements/log.jsonl']);
const isRecordPath = (rel) => APPEND_ONLY_DIRS.some(dir => rel.startsWith(dir));

const DEFAULT_SNAPSHOT_SETTINGS = { path: null, keepLast: 5, keepDaily: 7, keepWeekly: 4, exclude: [] };
const DEFAULT_MIRROR_SETTINGS = { path: null, keepLast: 5, keepDaily: 14, keepWeekly: 8 };

// ---- small helpers ---------------------------------------------------------

const missingOk = (err) => {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
  throw err;
};
const exists = (p) => fsp.lstat(p).then(() => true, () => false);
const isInside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
const modeString = (mode) => (mode & 0o777).toString(8).padStart(4, '0');
const parseMode = (mode) => (typeof mode === 'string' && /^0[0-7]{3}$/.test(mode) ? parseInt(mode, 8) : FILE_MODE);
const toNative = (rel) => rel.split('/');
const capped = (list) => list.slice(0, MAX_REPORTED);

// realpath of p, or of its nearest existing ancestor joined with the rest (p need not exist).
const realpathLoose = async (p) => {
  const abs = path.resolve(p);
  const real = await fsp.realpath(abs).catch(() => null);
  if (real) return real;
  const parent = path.dirname(abs);
  return parent === abs ? abs : path.join(await realpathLoose(parent), path.basename(abs));
};

// A manifest path must be a plain relative posix path: no empty, "." or ".." segments.
const assertRelPath = (rel) => {
  const ok = typeof rel === 'string' && rel.length > 0 && rel.length <= 4096 && !rel.includes('\0') &&
    !rel.includes('\\') && rel.split('/').every(seg => seg && seg !== '.' && seg !== '..');
  if (!ok) throw new HttpError(400, 'Invalid path in snapshot manifest');
  return rel;
};

// ---- ids -----------------------------------------------------------------------

const snapshotIdFor = (date) => date.toISOString().replace(/[:.]/g, '-');
const isSnapshotId = (id) => isSafeId(id) && ID_RE.test(id);
const assertSnapshotId = (id) => {
  assertSafeId(id, 'snapshot id');
  if (!ID_RE.test(id)) throw new HttpError(400, 'Invalid snapshot id');
  return id;
};
const idToIso = (id) => `${id.slice(0, 10)}T${id.slice(11, 13)}:${id.slice(14, 16)}:${id.slice(17, 19)}.${id.slice(20, 23)}Z`;

// ---- excludes --------------------------------------------------------------------

const globToRegex = (glob) => new RegExp(`^${[...glob].map((c) => {
  if (c === '*') return '[^/]*';
  if (c === '?') return '[^/]';
  return c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}).join('')}$`);

// (relPosixPath, isDirectory) => true when the path is excluded.
const compileExcludes = (patterns) => {
  const rules = patterns.map((raw) => {
    const dirOnly = raw.endsWith('/');
    const body = dirOnly ? raw.slice(0, -1) : raw;
    const anchored = body.includes('/');
    return { dirOnly, anchored, re: globToRegex(body.startsWith('/') ? body.slice(1) : body) };
  });
  return (rel, isDir) => rules.some(rule =>
    (!rule.dirOnly || isDir) && rule.re.test(rule.anchored ? rel : rel.slice(rel.lastIndexOf('/') + 1)));
};

const isValidExcludePattern = (p) => typeof p === 'string' && p.length > 0 && p.length <= 200 &&
  !p.includes('\0') && !p.includes('\\') && p !== '/' && !p.split('/').includes('..');

// ---- files -----------------------------------------------------------------------

const hashFile = async (file) => {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha256: hash.digest('hex'), size };
};

// Copies src to a new file dest (never overwriting) with mode 0600, hashing what was written.
const copyWithHash = async (src, dest) => {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const tap = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    }
  });
  await pipeline(fs.createReadStream(src), tap, fs.createWriteStream(dest, { flags: 'wx', mode: FILE_MODE }));
  await fsp.chmod(dest, FILE_MODE);
  return { sha256: hash.digest('hex'), size };
};

// Creates dir and any missing parents up to a directory already in `made`, each 0700.
const ensureDir = async (dir, made) => {
  if (made.has(dir)) return;
  await ensureDir(path.dirname(dir), made);
  await fsp.mkdir(dir, { mode: DIR_MODE }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  await fsp.chmod(dir, DIR_MODE);
  made.add(dir);
};

// Regular files under base as relative posix paths (sorted), plus non-regular entries as skipped.
// Directories in skipPaths (absolute, real) and excluded paths are not entered; symlinks are never followed.
const walkTree = async (base, { excluded = () => false, skipPaths = new Set() } = {}) => {
  const files = [];
  const skipped = [];
  const visit = async (rel) => {
    const abs = rel ? path.join(base, ...toNative(rel)) : base;
    const entries = await fsp.readdir(abs, { withFileTypes: true }).catch(err => missingOk(err) || []);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipPaths.has(path.join(abs, entry.name)) && !excluded(child, true)) await visit(child);
      } else if (!excluded(child, false)) {
        if (entry.isFile()) files.push(child);
        else skipped.push({ path: child, reason: entry.isSymbolicLink() ? 'symlink' : 'not a regular file' });
      }
    }
  };
  await visit('');
  return { files, skipped };
};

// ---- snapshot directories -----------------------------------------------------------

const listIds = async (root) => {
  const entries = await fsp.readdir(root, { withFileTypes: true }).catch(err => missingOk(err) || []);
  return entries.filter(e => e.isDirectory() && isSnapshotId(e.name)).map(e => e.name).sort().reverse();
};

const existingSnapshot = async (root, id) => {
  assertSnapshotId(id);
  const dir = resolveInside(root, id);
  const stats = await fsp.lstat(dir).catch(missingOk);
  if (!stats || !stats.isDirectory()) throw new HttpError(404, 'Snapshot not found');
  return dir;
};

const readManifest = async (dir) => {
  const manifest = await readJson(path.join(dir, MANIFEST), null).catch(() => null);
  if (!manifest || !Array.isArray(manifest.files)) throw new HttpError(422, 'Snapshot manifest is missing or unreadable');
  return manifest;
};

const writeManifest = (dir, manifest) => writeJsonAtomic(path.join(dir, MANIFEST), manifest, { mode: FILE_MODE });

// Files the manifest promises, keyed by their path inside the snapshot directory.
const expectedFiles = (manifest) => {
  const expected = new Map();
  for (const entry of manifest.files) expected.set(`data/${assertRelPath(entry.path)}`, entry);
  if (manifest.neo4j?.status === 'ok') {
    if (!EXPORT_NAME_RE.test(manifest.neo4j.fileName || '')) throw new HttpError(400, 'Invalid Neo4j export name in snapshot manifest');
    expected.set(`neo4j/${manifest.neo4j.fileName}`, manifest.neo4j);
  }
  return expected;
};

// The newest verified snapshot in root (older than `before`, when given), for hard-link reuse.
const previousSnapshot = async (root, before = null) => {
  for (const id of await listIds(root)) {
    if (before && id >= before) continue;
    const dir = path.join(root, id);
    const manifest = await readManifest(dir).catch(() => null);
    if (manifest?.verification?.ok !== true) continue;
    return { dir, byRel: expectedFiles(manifest) };
  }
  return null;
};

const sameContent = (a, b) => a.size === b.size && a.sha256 === b.sha256 && a.mtimeMs === b.mtimeMs;
const tryLink = (link, from, to) => link(from, to).then(() => true, () => false);

// ---- verify --------------------------------------------------------------------------

const verifyDir = async (dir, manifest) => {
  const expected = expectedFiles(manifest);
  const missing = [];
  const changed = [];
  for (const [rel, entry] of expected) {
    const abs = resolveInside(dir, ...toNative(rel));
    const stats = await fsp.lstat(abs).catch(missingOk);
    if (!stats || !stats.isFile()) {
      missing.push(rel);
      continue;
    }
    const { sha256, size } = await hashFile(abs);
    if (sha256 !== entry.sha256 || size !== entry.size) changed.push(rel);
  }
  const extra = [];
  for (const sub of ['data', 'neo4j']) {
    const { files, skipped } = await walkTree(path.join(dir, sub));
    for (const rel of [...files, ...skipped.map(s => s.path)]) {
      if (!expected.has(`${sub}/${rel}`)) extra.push(`${sub}/${rel}`);
    }
  }
  return {
    ok: missing.length === 0 && changed.length === 0 && extra.length === 0,
    checkedAt: new Date().toISOString(),
    checked: expected.size,
    missing,
    changed,
    extra
  };
};

const summarize = (report) => ({
  ok: report.ok,
  checkedAt: report.checkedAt,
  checked: report.checked,
  missing: capped(report.missing),
  changed: capped(report.changed),
  extra: capped(report.extra)
});

// Re-hashes every file against the manifest; records the result in the manifest.
const verifySnapshot = async (root, id) => {
  const dir = await existingSnapshot(root, id);
  const manifest = await readManifest(dir);
  const report = await verifyDir(dir, manifest);
  await writeManifest(dir, { ...manifest, verification: summarize(report) });
  return { id, ...report };
};

// Merges fields (e.g. the mirror result) into a snapshot's manifest.
const annotateSnapshot = async (root, id, fields) => {
  const dir = await existingSnapshot(root, id);
  await writeManifest(dir, { ...await readManifest(dir), ...fields });
};

// ---- create --------------------------------------------------------------------------

const prepareRoot = async (root) => {
  const created = await fsp.mkdir(root, { recursive: true, mode: DIR_MODE });
  if (created) await fsp.chmod(root, DIR_MODE);
  return fsp.realpath(root);
};

const freeId = async (root, start) => {
  let ms = start;
  let id = snapshotIdFor(new Date(ms));
  while (await exists(path.join(root, id)) || await exists(path.join(root, PARTIAL_PREFIX + id))) {
    ms += 1;
    id = snapshotIdFor(new Date(ms));
  }
  return id;
};

/**
 * Takes a snapshot of dataDir into root. neo4j is { status: 'ok', path, fileName } for an export
 * to include, or { status: 'skipped', reason }. Resolves { success, id, dir, totals, neo4j,
 * verification, skipped }; rejects (with the partial directory removed) when the copy fails.
 */
const createSnapshot = async ({
  dataDir,
  root,
  exclude = [],
  excludePaths = [],
  neo4j = { status: 'skipped', reason: 'Not requested' },
  reason = 'manual',
  appVersion = APP_VERSION,
  now = Date.now,
  link = fsp.link,
  copy = copyWithHash
}) => {
  const base = await fsp.realpath(dataDir);
  const realRoot = await prepareRoot(root);
  const id = await freeId(root, now());
  const partial = path.join(root, PARTIAL_PREFIX + id);
  await fsp.mkdir(partial, { mode: DIR_MODE });
  await fsp.chmod(partial, DIR_MODE);

  const build = async () => {
    const excludes = [...DEFAULT_EXCLUDES, ...exclude.filter(isValidExcludePattern)];
    const skipPaths = new Set([realRoot, ...await Promise.all(excludePaths.filter(Boolean).map(realpathLoose))]);
    const { files, skipped } = await walkTree(base, { excluded: compileExcludes(excludes), skipPaths });
    const previous = await previousSnapshot(root);
    const made = new Set([partial]);
    const entries = [];
    let linked = 0;
    let copied = 0;

    for (const rel of files) {
      const src = path.join(base, ...toNative(rel));
      const stats = await fsp.lstat(src).catch(missingOk);
      if (!stats || !stats.isFile()) {
        skipped.push({ path: rel, reason: 'vanished' });
        continue;
      }
      const dest = path.join(partial, 'data', ...toNative(rel));
      await ensureDir(path.dirname(dest), made);
      const entry = { path: rel, size: stats.size, mode: modeString(stats.mode), mtimeMs: stats.mtimeMs, sha256: null };

      const prev = previous?.byRel.get(`data/${rel}`);
      if (prev && prev.size === stats.size && prev.mtimeMs === stats.mtimeMs) {
        const { sha256 } = await hashFile(src);
        if (sha256 === prev.sha256 && await tryLink(link, path.join(previous.dir, 'data', ...toNative(rel)), dest)) {
          entries.push({ ...entry, sha256 });
          linked++;
          continue;
        }
      }

      const written = await copy(src, dest).catch(async (err) => {
        if (err.code !== 'ENOENT') throw err;
        await fsp.rm(dest, { force: true });
        return null;
      });
      if (!written) {
        skipped.push({ path: rel, reason: 'vanished' });
        continue;
      }
      await fsp.utimes(dest, stats.atime, stats.mtime);
      entries.push({ ...entry, size: written.size, sha256: written.sha256 });
      copied++;
    }

    let neo4jEntry = { status: 'skipped', reason: neo4j.reason || 'Unknown' };
    if (neo4j.status === 'ok') {
      const fileName = path.basename(neo4j.fileName || '');
      if (!EXPORT_NAME_RE.test(fileName)) throw new Error('Invalid Neo4j export file name');
      await ensureDir(path.join(partial, 'neo4j'), made);
      const written = await copy(neo4j.path, path.join(partial, 'neo4j', fileName));
      neo4jEntry = { status: 'ok', fileName, size: written.size, sha256: written.sha256 };
    }

    const manifest = {
      format: FORMAT,
      id,
      createdAt: idToIso(id),
      completedAt: new Date().toISOString(),
      appVersion,
      reason,
      excludes,
      files: entries,
      skipped,
      neo4j: neo4jEntry,
      totals: {
        files: entries.length,
        bytes: entries.reduce((sum, e) => sum + e.size, 0),
        linked,
        copied,
        skipped: skipped.length
      }
    };
    await writeManifest(partial, manifest);

    // Restore rehearsal: re-read everything just written before the snapshot becomes visible
    const verification = summarize(await verifyDir(partial, manifest));
    await writeManifest(partial, { ...manifest, verification });

    const dir = path.join(root, id);
    await fsp.rename(partial, dir);
    return { success: true, id, totals: manifest.totals, neo4j: neo4jEntry, verification, skipped: capped(skipped) };
  };

  return build().catch(async (err) => {
    await fsp.rm(partial, { recursive: true, force: true });
    throw err;
  });
};

// ---- list, delete, retention ------------------------------------------------------------

const listSnapshots = async (root) => Promise.all((await listIds(root)).map(async (id) => {
  const manifest = await readManifest(path.join(root, id)).catch(() => null);
  if (!manifest) return { id, createdAt: idToIso(id), error: 'Manifest missing or unreadable', verified: false };
  const totals = manifest.totals || {};
  return {
    id,
    createdAt: manifest.createdAt,
    reason: manifest.reason,
    appVersion: manifest.appVersion,
    files: totals.files,
    bytes: totals.bytes,
    linked: totals.linked,
    copied: totals.copied,
    skipped: totals.skipped,
    neo4j: manifest.neo4j,
    verified: manifest.verification?.ok === true,
    verifiedAt: manifest.verification?.checkedAt || null,
    mirror: manifest.mirror || null
  };
}));

const deleteSnapshot = async (root, id) => {
  const dir = await existingSnapshot(root, id);
  await fsp.rm(dir, { recursive: true, force: true });
  return { id };
};

// Monday of the ISO week the id falls in (UTC), as YYYY-MM-DD.
const weekKey = (id) => {
  const day = new Date(`${id.slice(0, 10)}T00:00:00.000Z`);
  const offset = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
};

// Which ids to keep: the newest keepLast, the newest of each of the last keepDaily days and
// keepWeekly ISO weeks (UTC). The newest snapshot is always kept.
const planRetention = (ids, { keepLast = 0, keepDaily = 0, keepWeekly = 0 } = {}) => {
  const sorted = [...ids].sort().reverse();
  const keep = new Set(sorted.slice(0, Math.max(1, keepLast)));
  const pick = (keyOf, limit) => {
    const seen = new Set();
    for (const id of sorted) {
      const key = keyOf(id);
      if (seen.has(key)) continue;
      if (seen.size >= limit) break;
      seen.add(key);
      keep.add(id);
    }
  };
  pick(id => id.slice(0, 10), keepDaily);
  pick(weekKey, keepWeekly);
  return { keep: sorted.filter(id => keep.has(id)), remove: sorted.filter(id => !keep.has(id)) };
};

// Applies retention to root, sparing `protect`, and removes stale .partial directories other
// than activePartial (the one being written).
const pruneSnapshots = async (root, retention, { protect = [], activePartial = null } = {}) => {
  const { remove } = planRetention(await listIds(root), retention);
  const spared = new Set(protect);
  const removed = [];
  for (const id of remove) {
    if (spared.has(id)) continue;
    await fsp.rm(path.join(root, id), { recursive: true, force: true });
    removed.push(id);
  }
  const names = await fsp.readdir(root).catch(err => missingOk(err) || []);
  for (const name of names) {
    if (name.startsWith(PARTIAL_PREFIX) && name !== activePartial && isSnapshotId(name.slice(PARTIAL_PREFIX.length))) {
      await fsp.rm(path.join(root, name), { recursive: true, force: true });
    }
  }
  return { removed };
};

// ---- restore ------------------------------------------------------------------------------

const readText = (file) => fsp.readFile(file, 'utf8').catch(err => missingOk(err) ?? '');
const nonEmptyLines = (text) => text.split('\n').filter(Boolean);

// The snapshot log's lines the disk log lacks (exact match), once each, in snapshot order.
const missingLogLines = (snapshotText, diskText) => {
  const present = new Set(nonEmptyLines(diskText));
  return [...new Set(nonEmptyLines(snapshotText).filter(line => !present.has(line)))];
};

/**
 * What restoring snapshot id into dataDir would change: files to add (missing now), to update
 * (content or mode differ), how many are unchanged, files in data/ the snapshot does not have
 * (extra; kept unless the restore asks to delete them), logs to merge ({ path, lines }: the
 * published-records log gains the snapshot's lines it lacks) and files a restore leaves alone
 * (preserved: the append-only audit log, and published records that differ from the
 * snapshot's). Published records are never listed as extra. Changes nothing.
 */
const planRestore = async ({ dataDir, root, id, excludePaths = [] }) => {
  const dir = await existingSnapshot(root, id);
  const manifest = await readManifest(dir);
  const base = await fsp.realpath(dataDir);
  const preserves = compileExcludes(RESTORE_PRESERVES);
  // rel itself or one of its parent directories matches
  const isPreserved = (rel) => {
    const parts = rel.split('/');
    return parts.some((_, i) => preserves(parts.slice(0, i + 1).join('/'), i < parts.length - 1));
  };
  const inSnapshot = new Set();
  const add = [];
  const update = [];
  const merge = [];
  const preserved = [];
  let unchanged = 0;

  for (const entry of manifest.files) {
    const rel = assertRelPath(entry.path);
    inSnapshot.add(rel);
    if (isPreserved(rel)) {
      preserved.push(rel);
      continue;
    }
    const target = resolveInside(base, ...toNative(rel));
    const stats = await fsp.lstat(target).catch(missingOk);
    if (!stats) {
      add.push(rel);
    } else if (isRecordPath(rel)) {
      const same = stats.isFile() && (await hashFile(target)).sha256 === entry.sha256 && (stats.mode & 0o777) === parseMode(entry.mode);
      const lines = !same && stats.isFile() && MERGED_LOGS.has(rel)
        ? missingLogLines(await readText(resolveInside(dir, 'data', ...toNative(rel))), await readText(target)).length
        : 0;
      if (same) unchanged++;
      else if (lines > 0) merge.push({ path: rel, lines });
      else preserved.push(rel);
    } else if (!stats.isFile()) {
      update.push(rel);
    } else {
      const { sha256 } = await hashFile(target);
      if (sha256 === entry.sha256 && (stats.mode & 0o777) === parseMode(entry.mode)) unchanged++;
      else update.push(rel);
    }
  }

  const excludes = [...(Array.isArray(manifest.excludes) ? manifest.excludes : DEFAULT_EXCLUDES), ...RESTORE_PRESERVES].filter(isValidExcludePattern);
  const skipPaths = new Set(await Promise.all([root, ...excludePaths].filter(Boolean).map(realpathLoose)));
  const { files } = await walkTree(base, { excluded: compileExcludes(excludes), skipPaths });
  const extra = files.filter(rel => !inSnapshot.has(rel) && !isRecordPath(rel));

  return { id, add, update, unchanged, extra, merge, preserved, neo4j: manifest.neo4j || null };
};

// Creates the directories from base down to dir (0700 when new), refusing symlinks and non-directories.
const ensureRealDir = async (base, dir) => {
  const rel = path.relative(base, dir);
  let current = base;
  for (const segment of rel ? rel.split(path.sep) : []) {
    current = path.join(current, segment);
    const stats = await fsp.lstat(current).catch(missingOk);
    if (!stats) {
      await fsp.mkdir(current, { mode: DIR_MODE });
      await fsp.chmod(current, DIR_MODE);
    } else if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to restore through a symlink (${path.relative(base, current)})`);
    } else if (!stats.isDirectory()) {
      throw new Error(`${path.relative(base, current)} is not a directory`);
    }
  }
};

let restoreCounter = 0;

// Puts a published record's temp file (complete, with its mode and mtime, beside target) at target
// only where there is none: a hard link, which fails when target exists. Where the filesystem has no
// hard links, the temp file is renamed into place after checking target is still absent, so a crash
// never leaves a half-written record (only the short gap between check and rename is unguarded).
const placeRecord = async (tmp, target) => {
  const linked = await fsp.link(tmp, target).then(() => true, (err) => {
    if (err.code === 'EEXIST') throw err;
    return false;
  });
  if (linked) return fsp.rm(tmp);
  if (await fsp.lstat(target).then(() => true, missingOk)) {
    throw Object.assign(new Error(`EEXIST: file already exists, ${target}`), { code: 'EEXIST' });
  }
  await fsp.rename(tmp, target);
};

/**
 * Copies the planned files from snapshot id back into dataDir with their recorded modes and
 * mtimes. Each file is written to a temp file beside its target and renamed over it; a published
 * record is linked (or, without hard links, renamed after a check) instead, so it never replaces one. Logs to merge gain
 * the snapshot's lines they lack, appended (worked out again here, so a line written since the
 * plan is not duplicated); mergedLines counts them. Extra files are deleted only with deleteExtra.
 * Per-file failures are collected in errors.
 */
const applyRestore = async ({ dataDir, root, id, plan, deleteExtra = false }) => {
  const dir = await existingSnapshot(root, id);
  const manifest = await readManifest(dir);
  const byPath = new Map(manifest.files.map(entry => [entry.path, entry]));
  const base = await fsp.realpath(dataDir);
  const errors = [];

  const restoreFile = async (rel) => {
    const entry = byPath.get(assertRelPath(rel));
    if (!entry) {
      errors.push({ path: rel, error: 'Not in the snapshot' });
      return false;
    }
    const target = resolveInside(base, ...toNative(rel));
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.restore-${process.pid}-${restoreCounter++}.tmp`);
    const write = async () => {
      await ensureRealDir(base, path.dirname(target));
      await fsp.copyFile(resolveInside(dir, 'data', ...toNative(rel)), tmp, fs.constants.COPYFILE_EXCL);
      await fsp.chmod(tmp, parseMode(entry.mode));
      if (Number.isFinite(entry.mtimeMs)) await fsp.utimes(tmp, entry.mtimeMs / 1000, entry.mtimeMs / 1000);
      if (!isRecordPath(rel)) return fsp.rename(tmp, target);
      // A published record that appeared since the plan is never replaced
      await placeRecord(tmp, target);
    };
    return write().then(() => true, async (err) => {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      errors.push({ path: rel, error: err.message });
      return false;
    });
  };

  // Appends the snapshot's missing lines to the log on disk, each on its own line; never rewrites it.
  // Resolves how many lines it appended.
  const mergeLog = async (rel) => {
    const append = async () => {
      if (!MERGED_LOGS.has(rel)) throw new Error('Only an append-only log (published records, burns, canons, plugin statements) can be merged');
      const target = resolveInside(base, ...toNative(rel));
      await ensureRealDir(base, path.dirname(target));
      const stats = await fsp.lstat(target).catch(missingOk);
      if (!stats || !stats.isFile()) throw new Error('Not a regular file');
      const diskText = await readText(target);
      const lines = missingLogLines(await readText(resolveInside(dir, 'data', ...toNative(rel))), diskText);
      if (lines.length === 0) return 0;
      const lead = diskText && !diskText.endsWith('\n') ? '\n' : '';
      await fsp.appendFile(target, `${lead}${lines.join('\n')}\n`);
      return lines.length;
    };
    return append().catch((err) => {
      errors.push({ path: rel, error: err.message });
      return 0;
    });
  };

  let added = 0;
  let updated = 0;
  let merged = 0;
  let mergedLines = 0;
  let deleted = 0;
  for (const rel of plan.add) if (await restoreFile(rel)) added++;
  for (const rel of plan.update) if (await restoreFile(rel)) updated++;
  for (const { path: rel } of plan.merge || []) {
    const lines = await mergeLog(rel);
    if (lines > 0) merged++;
    mergedLines += lines;
  }

  if (deleteExtra) {
    // planRestore never lists published records as extra; a plan built elsewhere cannot delete them either
    for (const rel of plan.extra.filter(rel => !isRecordPath(rel))) {
      const target = resolveInside(base, ...toNative(assertRelPath(rel)));
      const removed = await ensureRealDir(base, path.dirname(target))
        .then(() => fsp.unlink(target))
        .then(() => true, (err) => {
          errors.push({ path: rel, error: err.message });
          return false;
        });
      if (removed) deleted++;
    }
  }

  return {
    added,
    updated,
    merged,
    mergedLines,
    unchanged: plan.unchanged,
    preserved: plan.preserved?.length || 0,
    deleted,
    keptExtra: deleteExtra ? plan.extra.length - deleted : plan.extra.length,
    errors
  };
};

// ---- mirror --------------------------------------------------------------------------------

const fail = (error) => ({ ok: false, error });

// A mirror must be an absolute, existing, writable directory outside the snapshot root and data/.
const validateMirrorPath = async (candidate, { root, dataDir }) => {
  if (typeof candidate !== 'string' || !candidate || candidate.includes('\0') || !path.isAbsolute(candidate)) {
    return fail('Mirror path must be an absolute path');
  }
  const stats = await fsp.stat(candidate).catch(() => null);
  if (!stats) return fail('Mirror path does not exist');
  if (!stats.isDirectory()) return fail('Mirror path is not a directory');
  const writable = await fsp.access(candidate, fs.constants.W_OK).then(() => true, () => false);
  if (!writable) return fail('Mirror path is not writable');
  const real = await fsp.realpath(candidate);
  if (isInside(real, await realpathLoose(root))) return fail('Mirror path must not be inside the snapshot directory');
  if (isInside(real, await realpathLoose(dataDir))) return fail('Mirror path must not be inside data/');
  return { ok: true, path: real };
};

/**
 * Copies snapshot id from root into mirrorPath/<id> (via .partial-<id>), hard-linking files that
 * match the previous snapshot in the mirror, then applies the mirror's retention. Never throws:
 * resolves { ok: false, error } on any failure.
 */
const mirrorSnapshot = async ({ root, id, mirrorPath, dataDir, retention, link = fsp.link }) => {
  const check = await validateMirrorPath(mirrorPath, { root, dataDir });
  if (!check.ok) return { ok: false, path: mirrorPath, error: check.error };
  const mirror = check.path;

  const copyAll = async () => {
    const source = await existingSnapshot(root, id);
    const manifest = await readManifest(source);
    const target = path.join(mirror, id);
    if (await exists(target)) return { ok: true, path: mirror, id, linked: 0, copied: 0, pruned: [], alreadyMirrored: true };

    const partial = path.join(mirror, PARTIAL_PREFIX + id);
    await fsp.rm(partial, { recursive: true, force: true });
    await fsp.mkdir(partial, { mode: DIR_MODE });
    await fsp.chmod(partial, DIR_MODE);
    const write = async () => {
      const previous = await previousSnapshot(mirror, id);
      const made = new Set([partial]);
      let linked = 0;
      let copied = 0;
      for (const [rel, entry] of expectedFiles(manifest)) {
        const dest = path.join(partial, ...toNative(rel));
        await ensureDir(path.dirname(dest), made);
        const prev = previous?.byRel.get(rel);
        if (prev && sameContent(prev, entry) && await tryLink(link, path.join(previous.dir, ...toNative(rel)), dest)) {
          linked++;
          continue;
        }
        const written = await copyWithHash(path.join(source, ...toNative(rel)), dest);
        if (written.sha256 !== entry.sha256) throw new Error(`Mirror copy of ${rel} does not match the manifest`);
        copied++;
      }
      await copyWithHash(path.join(source, MANIFEST), path.join(partial, MANIFEST));
      await fsp.rename(partial, target);
      const { removed } = await pruneSnapshots(mirror, retention);
      return { ok: true, path: mirror, id, linked, copied, pruned: removed };
    };
    return write().catch(async (err) => {
      await fsp.rm(partial, { recursive: true, force: true });
      throw err;
    });
  };

  return copyAll().catch(err => ({ ok: false, path: mirror, error: err.message }));
};

// ---- location -------------------------------------------------------------------------------

// snapshots.path when set; otherwise beside the Neo4j exports (<parent>/snapshots when backupPath
// is the usual .../neo4j directory, else <backupPath>/snapshots).
const resolveSnapshotRoot = (config) => {
  if (config.snapshots?.path) return path.normalize(config.snapshots.path);
  const backupPath = path.resolve(config.backupPath);
  return path.basename(backupPath) === 'neo4j'
    ? path.join(path.dirname(backupPath), 'snapshots')
    : path.join(backupPath, 'snapshots');
};

module.exports = {
  DEFAULT_EXCLUDES,
  DEFAULT_SNAPSHOT_SETTINGS,
  DEFAULT_MIRROR_SETTINGS,
  snapshotIdFor,
  isSnapshotId,
  assertSnapshotId,
  compileExcludes,
  isValidExcludePattern,
  copyWithHash,
  createSnapshot,
  listSnapshots,
  deleteSnapshot,
  verifySnapshot,
  annotateSnapshot,
  planRetention,
  pruneSnapshots,
  planRestore,
  applyRestore,
  validateMirrorPath,
  mirrorSnapshot,
  resolveSnapshotRoot,
  realpathLoose,
  isInside
};
