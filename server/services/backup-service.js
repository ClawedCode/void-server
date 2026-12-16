/**
 * Backup Service
 *
 * Neo4j exports plus full snapshots of data/ (backup-snapshots.js). The schedule in backup.json
 * (manual, hourly, daily or weekly at a time) runs as the "backup" scheduler job, which this
 * service owns: each run takes a snapshot of data/ together with a Neo4j export (or without it,
 * marked skipped, when Neo4j is down), verifies it, prunes old snapshots and mirrors it when a
 * mirror is set. Toggling the job from the Jobs page writes through to backup.json.
 */

const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');
const { DATA_DIR } = require('../utils/data-dir');
const EventEmitter = require('events');
const { broadcast } = require('../utils/broadcast');
const { getNeo4jService } = require('./neo4j-service');
const { exportGraph, restoreGraph, countSections } = require('./neo4j-export');
const { writeJsonAtomic, writeFileAtomic } = require('../lib/atomic-json');
const { getScheduler } = require('./scheduler');
const { parseCron } = require('../lib/cron');
const { HttpError } = require('../lib/http-error');
const snaps = require('./backup-snapshots');
const { coreNotice } = require('./core-notices');
const { toNumber } = require('../lib/neo4j-number');

const BACKUP_JOB = 'backup';
// The `error` of a backup, restore or health check that found Neo4j down (the routes answer 503 for it)
const NEO4J_UNAVAILABLE = 'Neo4j is not available';
const BACKUP_MAX_RUNTIME_MS = 2 * 60 * 60 * 1000;

// backup.json schedule + time -> scheduler schedule (local time; weekly runs on Sunday)
function scheduleFromConfig({ schedule, time }) {
  const [hours, minutes] = (TIME_RE.test(time || '') ? time : '02:00').split(':').map(Number);
  switch (schedule) {
    case 'hourly': return { type: 'cron', cron: `${minutes} * * * *` };
    case 'daily': return { type: 'cron', cron: `${minutes} ${hours} * * *` };
    case 'weekly': return { type: 'cron', cron: `${minutes} ${hours} * * 0` };
    default: return isCronExpression(schedule) ? { type: 'cron', cron: schedule.trim() } : { type: 'manual' };
  }
}

// Older installs stored a cron expression in backup.json's schedule; it keeps its meaning.
// parseCron throws on bad input, and a corrupt config must not stop the server booting.
function isCronExpression(value) {
  if (typeof value !== 'string' || value.trim().split(/\s+/).length !== 5) return false;
  try {
    parseCron(value.trim());
    return true;
  } catch {
    return false;
  }
}

const SCHEDULES = ['manual', 'hourly', 'daily', 'weekly'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isDayCount = (value) => Number.isFinite(value) && value >= 0;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isKeepCount = (value) => Number.isInteger(value) && value >= 0 && value <= 1000;
const isOptionalAbsolutePath = (value) => value === null || value === '' ||
  (typeof value === 'string' && !value.includes('\0') && path.isAbsolute(value));
const isExcludeList = (value) => Array.isArray(value) && value.length <= 100 && value.every(snaps.isValidExcludePattern);

// Known nested config fields and their validators.
const NESTED_FIELDS = {
  retention: { keepDays: isDayCount, archiveDays: isDayCount },
  compression: { enabled: (v) => typeof v === 'boolean', afterDays: isDayCount },
  snapshots: { path: isOptionalAbsolutePath, keepLast: isKeepCount, keepDaily: isKeepCount, keepWeekly: isKeepCount, exclude: isExcludeList },
  mirror: { path: isOptionalAbsolutePath, keepLast: isKeepCount, keepDaily: isKeepCount, keepWeekly: isKeepCount }
};

// '' clears an optional path; others are normalized.
const normalizeOptionalPath = (value) => (value ? path.normalize(value) : null);

// Validate a config update and keep only known keys; `enabled` changes only through toggle().
// Returns { updates } or { error }.
function sanitizeConfigUpdate(input) {
  if (!isPlainObject(input)) return { error: 'Config must be an object' };
  const updates = {};

  if (input.backupPath !== undefined) {
    const p = input.backupPath;
    if (typeof p !== 'string' || p.includes('\0') || !path.isAbsolute(p)) {
      return { error: 'backupPath must be an absolute path' };
    }
    updates.backupPath = path.normalize(p);
  }

  if (input.schedule !== undefined) {
    if (!SCHEDULES.includes(input.schedule)) return { error: `schedule must be one of ${SCHEDULES.join(', ')}` };
    updates.schedule = input.schedule;
  }

  if (input.time !== undefined) {
    if (typeof input.time !== 'string' || !TIME_RE.test(input.time)) return { error: 'time must be HH:MM (24-hour)' };
    updates.time = input.time;
  }

  for (const [section, fields] of Object.entries(NESTED_FIELDS)) {
    if (input[section] === undefined) continue;
    if (!isPlainObject(input[section])) return { error: `${section} must be an object` };
    const picked = {};
    for (const [field, isValid] of Object.entries(fields)) {
      const value = input[section][field];
      if (value === undefined) continue;
      if (!isValid(value)) return { error: `${section}.${field} is invalid` };
      picked[field] = field === 'path' ? normalizeOptionalPath(value) : value;
    }
    updates[section] = picked;
  }

  return { updates };
}

class BackupService extends EventEmitter {
  // neo4j: the graph service to use (tests pass a fake); defaults to the shared one.
  // records: what runs on the published records after a snapshot restore (tests pass a fake).
  // statementPins: what pins the owner's plugin statements again after a restore (tests pass a fake).
  constructor({ scheduler, dataDir, neo4j, records, statementPins } = {}) {
    super();
    this.scheduler = scheduler || getScheduler();
    this.neo4j = neo4j || null;
    this.records = records || null;
    this.statementPins = statementPins || null;

    this.dataDir = dataDir || DATA_DIR;
    this.configDir = this.dataDir;
    this.configFile = path.join(this.configDir, 'backup.json');
    this.historyFile = path.join(this.configDir, 'backup-history.json');

    this.config = null;
    this.isRunning = false;
    this.snapshotRunning = false;
    this.restoring = false;
    this.lastSnapshot = null;
    this.lastRun = null;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;

    await fs.mkdir(this.configDir, { recursive: true });
    this.config = await this.loadConfig();

    this.initialized = true;
    this.log('Backup service initialized');
  }

  async loadConfig() {
    const defaultConfig = {
      enabled: false,
      schedule: 'daily',
      time: '02:00',
      backupPath: path.join(this.dataDir, 'backups', 'neo4j'),
      retention: {
        keepDays: 7,
        archiveDays: 30
      },
      compression: {
        enabled: true,
        afterDays: 7
      },
      snapshots: { ...snaps.DEFAULT_SNAPSHOT_SETTINGS },
      mirror: { ...snaps.DEFAULT_MIRROR_SETTINGS }
    };

    const content = await fs.readFile(this.configFile, 'utf8').catch(() => null);
    if (!content) {
      await this.saveConfig(defaultConfig);
      return defaultConfig;
    }

    // Sections fill in field by field, so older files pick up new settings with their defaults
    const loaded = JSON.parse(content);
    const config = { ...defaultConfig, ...loaded };
    for (const section of Object.keys(NESTED_FIELDS)) {
      config[section] = { ...defaultConfig[section], ...(isPlainObject(loaded[section]) ? loaded[section] : {}) };
    }
    return config;
  }

  async saveConfig(config) {
    await writeJsonAtomic(this.configFile, config);
    this.config = config;
    this.emit('config:updated', config);
  }

  // The shared Neo4j service, looked up on first use. Never closed here: other services use it too.
  graph() {
    return this.neo4j || getNeo4jService();
  }

  async getStatus() {
    await this.initialize();

    const history = await this.getBackupHistory();
    const lastBackup = history.backups[0] || null;

    let backupDirSize = 0;
    let backupCount = 0;

    const backupDirExists = await fs.access(this.config.backupPath).then(() => true).catch(() => false);
    if (backupDirExists) {
      const files = await fs.readdir(this.config.backupPath);
      backupCount = files.filter(f => f.endsWith('.json') || f.endsWith('.json.gz')).length;

      const { stdout } = await new Promise((resolve) => {
        execFile('du', ['-sk', this.config.backupPath], (err, stdout) => {
          resolve({ stdout: err ? '0' : stdout });
        });
      });
      const sizeKB = parseInt(stdout.split('\t')[0]) || 0;
      backupDirSize = sizeKB * 1024;
    }

    return {
      success: true,
      enabled: this.config.enabled,
      running: this.isRunning,
      schedule: this.config.schedule,
      time: this.config.time,
      backupPath: this.config.backupPath,
      lastRun: this.lastRun || lastBackup?.timestamp || null,
      nextRun: this.scheduler.get(BACKUP_JOB)?.nextRun ?? null,
      metrics: {
        totalBackups: backupCount,
        totalSize: backupDirSize,
        lastBackupSize: lastBackup?.size || 0,
        successCount: history.backups.filter(b => b.success).length,
        failCount: history.backups.filter(b => !b.success).length
      },
      lastBackup,
      snapshots: {
        root: this.snapshotRoot(),
        running: this.snapshotRunning,
        restoring: this.restoring,
        last: this.lastSnapshot
      },
      config: this.config
    };
  }

  async toggle(enabled) {
    await this.initialize();

    this.config.enabled = enabled;
    await this.saveConfig(this.config);
    await this.startSchedule();

    broadcast('backup:toggled', { enabled });

    return {
      success: true,
      enabled,
      message: enabled ? 'Automated backups enabled' : 'Automated backups disabled'
    };
  }

  async updateConfig(input) {
    const { updates, error } = sanitizeConfigUpdate(input);
    if (error) return { success: false, error };

    await this.initialize();

    const next = { ...this.config, ...updates };
    for (const section of Object.keys(NESTED_FIELDS)) next[section] = { ...this.config[section], ...updates[section] };

    const locationError = await this.checkSnapshotLocations(next, updates);
    if (locationError) return { success: false, error: locationError };

    if (updates.backupPath) {
      await fs.mkdir(updates.backupPath, { recursive: true });
    }

    this.config = next;
    await this.saveConfig(this.config);
    await this.startSchedule();

    return {
      success: true,
      config: this.config
    };
  }

  // inSnapshot: part of a full snapshot (which already holds the lock), where Neo4j being down is
  // a skip rather than a failure. Refused with { success: false, busy: true } while a backup,
  // snapshot or restore runs. Any failure resolves { success: false, error } and skips pruning.
  async runBackup({ inSnapshot = false } = {}) {
    await this.initialize();
    if (!inSnapshot) {
      const busy = this.busyReason();
      if (busy) return { success: false, busy: true, error: busy };
    }

    this.isRunning = true;
    return this.backupSteps({ inSnapshot }).finally(() => { this.isRunning = false; });
  }

  async backupSteps({ inSnapshot }) {
    this.lastRun = new Date().toISOString();
    broadcast('backup:started', { timestamp: this.lastRun });
    this.log('Starting database backup...');

    const startTime = Date.now();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const backupFileName = `backup_${timestamp}.json`;
    const backupPath = path.join(this.config.backupPath, backupFileName);
    const base = { timestamp: this.lastRun, fileName: backupFileName, path: backupPath };

    const result = await this.writeExport(backupPath).then(
      ({ size, stats }) => ({ ...base, success: true, size, error: null, stats }),
      err => ({ ...base, success: false, size: 0, error: err.message, stats: {} })
    );
    result.duration = Date.now() - startTime;

    if (result.success) {
      this.log(`Backup complete: ${backupFileName} (${this.formatBytes(result.size)})`);
      this.log(`   ${Object.entries(result.stats).filter(([, n]) => n).map(([key, n]) => `${key}: ${n}`).join(', ') || 'empty graph'}`);
      await this.runMaintenance();
    } else {
      this.log(`Backup failed: ${result.error}`, 'error');
      if (!inSnapshot) coreNotice('backup-failed', { error: result.error });
    }

    await this.addToHistory(result);
    broadcast('backup:completed', result);
    return result;
  }

  // Exports the graph to backupPath (written whole or not at all). Rejects when Neo4j is down or a
  // query fails.
  async writeExport(backupPath) {
    const neo4j = this.graph();
    if (!await neo4j.isAvailable().catch(() => false)) throw new Error(NEO4J_UNAVAILABLE);

    const data = await exportGraph(neo4j);
    await writeFileAtomic(backupPath, JSON.stringify(data, null, 2));
    const { size } = await fs.stat(backupPath);
    return { size, stats: countSections(data) };
  }

  // Restores a Neo4j export (any version). Refused with { success: false, busy: true } while a
  // backup, snapshot or restore runs.
  async restoreBackup(backupData, options = {}) {
    await this.initialize();
    const busy = this.busyReason();
    if (busy) return { success: false, busy: true, error: busy, errors: [busy] };

    this.restoring = true;
    return this.restoreGraphSteps(backupData, options).finally(() => { this.restoring = false; });
  }

  async restoreGraphSteps(backupData, { clearExisting = false } = {}) {
    this.log('Starting database restore...');
    broadcast('restore:started', { timestamp: new Date().toISOString() });
    const startTime = Date.now();

    const neo4j = this.graph();
    const result = await neo4j.isAvailable().catch(() => false)
      ? await restoreGraph(neo4j, backupData, { clearExisting, log: (message) => this.log(message) })
      : { stats: countSections({}), error: NEO4J_UNAVAILABLE, errors: [NEO4J_UNAVAILABLE] };
    result.success = result.errors.length === 0;
    result.duration = Date.now() - startTime;

    const { stats, errors } = result;
    this.log(`Restore complete: ${stats.users} users, ${stats.memories} memories, ${stats.mentions} mentions, ${stats.relations} relations, ${stats.federationPeers} peers`);
    if (errors.length > 0) this.log(`   ${errors.length} errors occurred`, 'warning');

    // Restored memories may carry embeddings of another model, or none: count again what needs re-embedding
    if (stats.memories > 0) {
      await require('./memory-indexes').getMemoryIndexes().recount()
        .catch(err => this.log(`Could not count the memories to re-embed: ${err.message}`, 'warning'));
    }

    broadcast('restore:completed', result);
    return result;
  }

  // A missing file is a 404 HttpError
  async restoreFromFile(fileName) {
    await this.initialize();

    // Prevent path traversal - only allow basenames
    const sanitizedFileName = path.basename(fileName);
    const backupPath = path.join(this.config.backupPath, sanitizedFileName);
    const raw = await fs.readFile(backupPath).catch(() => null);
    if (!raw) throw new HttpError(404, `Backup file not found: ${fileName}`);

    const content = sanitizedFileName.endsWith('.gz') ? zlib.gunzipSync(raw) : raw;
    return this.restoreBackup(JSON.parse(content.toString('utf8')), { clearExisting: false });
  }

  async listBackups() {
    await this.initialize();

    const backupDirExists = await fs.access(this.config.backupPath).then(() => true).catch(() => false);
    if (!backupDirExists) {
      return { success: true, backups: [] };
    }

    const files = await fs.readdir(this.config.backupPath);
    const backups = [];

    for (const file of files) {
      if (!file.startsWith('backup_') || (!file.endsWith('.json') && !file.endsWith('.json.gz'))) {
        continue;
      }

      const filePath = path.join(this.config.backupPath, file);
      const stats = await fs.stat(filePath);

      backups.push({
        fileName: file,
        size: stats.size,
        created: stats.mtime.toISOString(),
        compressed: file.endsWith('.gz')
      });
    }

    // Sort by date descending
    backups.sort((a, b) => new Date(b.created) - new Date(a.created));

    return { success: true, backups };
  }

  async runMaintenance() {
    if (!this.config.compression.enabled) return;

    this.log('Running backup maintenance...');

    const backupDirExists = await fs.access(this.config.backupPath).then(() => true).catch(() => false);
    if (!backupDirExists) return;

    const files = await fs.readdir(this.config.backupPath);
    const jsonFiles = files.filter(f => f.endsWith('.json') && f.startsWith('backup_'));

    let compressed = 0;
    let deleted = 0;

    for (const file of jsonFiles) {
      const filePath = path.join(this.config.backupPath, file);
      const stats = await fs.stat(filePath);
      const ageInDays = (Date.now() - stats.mtimeMs) / (1000 * 60 * 60 * 24);

      if (ageInDays > this.config.compression.afterDays) {
        const ok = await this.gzipFile(filePath).then(() => true).catch(err => {
          this.log(`Failed to compress ${file}: ${err.message}`, 'warning');
          return false;
        });
        if (ok) compressed++;
      }
    }

    const gzFiles = files.filter(f => f.endsWith('.json.gz'));
    for (const file of gzFiles) {
      const filePath = path.join(this.config.backupPath, file);
      const stats = await fs.stat(filePath);
      const ageInDays = (Date.now() - stats.mtimeMs) / (1000 * 60 * 60 * 24);

      if (ageInDays > this.config.retention.archiveDays) {
        await fs.unlink(filePath);
        deleted++;
      }
    }

    if (compressed > 0 || deleted > 0) {
      this.log(`   Compressed ${compressed} files, deleted ${deleted} old backups`);
    }
  }

  // Like `gzip file`: writes file.gz (never overwriting), keeps the source mtime, then removes the source.
  async gzipFile(filePath) {
    const gzPath = `${filePath}.gz`;
    const stats = await fs.lstat(filePath);
    if (!stats.isFile()) throw new Error('not a regular file');

    await pipeline(
      fsSync.createReadStream(filePath),
      zlib.createGzip(),
      fsSync.createWriteStream(gzPath, { flags: 'wx' })
    ).catch(async err => {
      if (err.code !== 'EEXIST') await fs.unlink(gzPath).catch(() => {});
      throw err;
    });

    await fs.utimes(gzPath, stats.atime, stats.mtime);
    await fs.unlink(filePath);
  }

  async getBackupHistory(limit = 10) {
    const defaultHistory = {
      backups: [],
      stats: {
        totalBackups: 0,
        totalSuccess: 0,
        totalFailed: 0,
        averageDuration: 0,
        averageSize: 0
      }
    };

    const content = await fs.readFile(this.historyFile, 'utf8').catch(() => null);
    if (!content) {
      await writeJsonAtomic(this.historyFile, defaultHistory);
      return defaultHistory;
    }

    const history = JSON.parse(content);

    return {
      backups: history.backups.slice(0, limit),
      stats: history.stats
    };
  }

  async addToHistory(backup) {
    const history = await this.getBackupHistory(1000);

    history.backups.unshift(backup);

    history.stats.totalBackups = history.backups.length;
    history.stats.totalSuccess = history.backups.filter(b => b.success).length;
    history.stats.totalFailed = history.backups.filter(b => !b.success).length;

    const successfulBackups = history.backups.filter(b => b.success);
    if (successfulBackups.length > 0) {
      history.stats.averageDuration = Math.round(
        successfulBackups.reduce((sum, b) => sum + b.duration, 0) / successfulBackups.length
      );
      history.stats.averageSize = Math.round(
        successfulBackups.reduce((sum, b) => sum + b.size, 0) / successfulBackups.length
      );
    }

    await writeJsonAtomic(this.historyFile, history);
  }

  // ---- snapshots ----------------------------------------------------------

  snapshotRoot(config = this.config) {
    return snaps.resolveSnapshotRoot(config);
  }

  // Directories a snapshot of data/ must not enter besides the snapshot root itself.
  snapshotExcludePaths() {
    return [this.config.backupPath, this.config.mirror?.path].filter(Boolean);
  }

  // A config error for snapshot or mirror locations that changed, or null.
  async checkSnapshotLocations(next, updates) {
    const root = this.snapshotRoot(next);
    if (snaps.isInside(await snaps.realpathLoose(this.dataDir), await snaps.realpathLoose(root))) {
      return 'snapshots.path must not be the data directory or contain it';
    }
    const mirrorChanged = updates.mirror?.path !== undefined || updates.snapshots?.path !== undefined;
    if (next.mirror.path && mirrorChanged) {
      const check = await snaps.validateMirrorPath(next.mirror.path, { root, dataDir: this.dataDir });
      if (!check.ok) return check.error;
    }
    return null;
  }

  // Why a snapshot, restore or delete cannot start now, or null. A run of the scheduled job
  // passes fromJob, since the job itself shows as running.
  busyReason({ fromJob = false } = {}) {
    if (this.restoring) return 'A restore is in progress';
    if (this.snapshotRunning) return 'A snapshot is in progress';
    if (this.isRunning) return 'A Neo4j backup is in progress';
    if (!fromJob && this.scheduler.get(BACKUP_JOB)?.running) return 'The scheduled backup is running';
    return null;
  }

  isBusy() {
    return Boolean(this.busyReason());
  }

  assertIdle() {
    const reason = this.busyReason();
    if (reason) throw new HttpError(409, reason);
  }

  createDataSnapshot({ reason, neo4j }) {
    return snaps.createSnapshot({
      dataDir: this.dataDir,
      root: this.snapshotRoot(),
      exclude: this.config.snapshots.exclude,
      excludePaths: this.snapshotExcludePaths(),
      neo4j,
      reason
    });
  }

  /**
   * Full snapshot: Neo4j export (skipped with the reason when Neo4j is down), copy of data/,
   * verification, retention and the mirror. Resolves { success, id, totals, neo4j,
   * verification, pruned, mirror } or { success: false, error } (busy: true when refused).
   */
  async runSnapshot({ reason = 'manual', fromJob = false } = {}) {
    await this.initialize();
    const busy = this.busyReason({ fromJob });
    if (busy) return { success: false, busy: true, error: busy };

    this.snapshotRunning = true;
    const startedAt = Date.now();
    this.log(`Starting full snapshot (${reason})...`);
    broadcast('backup:snapshot:started', { timestamp: new Date(startedAt).toISOString() });

    const result = await this.snapshotSteps(reason).catch(err => ({ success: false, error: err.message }));
    result.duration = Date.now() - startedAt;
    this.lastSnapshot = { ...this.describeSnapshot(result), finishedAt: new Date().toISOString() };
    this.snapshotRunning = false;

    if (result.success) {
      const { files, linked, copied } = result.totals;
      this.log(`Snapshot ${result.id}: ${files} files (${linked} linked, ${copied} copied), Neo4j ${result.neo4j.status}, verified`, 'success');
    } else {
      this.log(`Snapshot failed: ${result.error}`, 'error');
      coreNotice('snapshot-failed', { error: result.error, scheduled: fromJob });
    }
    broadcast('backup:snapshot:completed', this.lastSnapshot);
    return result;
  }

  async snapshotSteps(reason) {
    const exported = await this.runBackup({ inSnapshot: true }).catch(err => ({ success: false, error: err.message }));
    const neo4j = exported.success
      ? { status: 'ok', path: exported.path, fileName: exported.fileName }
      : { status: 'skipped', reason: exported.error || 'Neo4j export failed' };
    if (!exported.success) this.log(`Neo4j export skipped: ${neo4j.reason}`, 'warning');

    const snapshot = await this.createDataSnapshot({ reason, neo4j });
    if (!snapshot.verification.ok) {
      return { ...snapshot, success: false, error: `Snapshot ${snapshot.id} failed verification`, pruned: [], mirror: null };
    }

    const root = this.snapshotRoot();
    const { removed: pruned } = await snaps.pruneSnapshots(root, this.config.snapshots);
    if (pruned.length) this.log(`Pruned ${pruned.length} old snapshot(s)`);

    let mirror = null;
    if (this.config.mirror?.path) {
      mirror = await snaps.mirrorSnapshot({
        root,
        id: snapshot.id,
        mirrorPath: this.config.mirror.path,
        dataDir: this.dataDir,
        retention: this.config.mirror
      });
      mirror = { ...mirror, at: new Date().toISOString() };
      if (!mirror.ok) this.log(`Mirror failed (snapshot kept): ${mirror.error}`, 'warning');
      await snaps.annotateSnapshot(root, snapshot.id, { mirror });
    }
    return { ...snapshot, pruned, mirror };
  }

  describeSnapshot(result) {
    return {
      success: result.success === true,
      id: result.id || null,
      error: result.error || null,
      duration: result.duration,
      totals: result.totals || null,
      neo4j: result.neo4j || null,
      verified: result.verification?.ok === true,
      pruned: result.pruned || [],
      mirror: result.mirror || null
    };
  }

  async listSnapshots() {
    await this.initialize();
    return {
      success: true,
      root: this.snapshotRoot(),
      running: this.snapshotRunning,
      restoring: this.restoring,
      last: this.lastSnapshot,
      settings: { snapshots: this.config.snapshots, mirror: this.config.mirror },
      snapshots: await snaps.listSnapshots(this.snapshotRoot())
    };
  }

  async verifySnapshot(id) {
    snaps.assertSnapshotId(id);
    await this.initialize();
    return snaps.verifySnapshot(this.snapshotRoot(), id);
  }

  async deleteSnapshot(id) {
    snaps.assertSnapshotId(id);
    await this.initialize();
    this.assertIdle();
    const result = await snaps.deleteSnapshot(this.snapshotRoot(), id);
    this.log(`Deleted snapshot ${id}`);
    return result;
  }

  // What to tell the owner about the graph: it is never restored from here.
  neo4jPairing(neo4j) {
    if (neo4j?.status !== 'ok') {
      return { status: 'skipped', fileName: null, note: `Neo4j is not restored automatically, and this snapshot has no Neo4j export (${neo4j?.reason || 'skipped'}).` };
    }
    return {
      status: 'ok',
      fileName: neo4j.fileName,
      note: `Neo4j is not restored automatically. The export taken with this snapshot is ${neo4j.fileName}: restore it under Restore from Backup (a copy is also in the snapshot's neo4j/ folder).`
    };
  }

  /**
   * Restores data/ from a snapshot. dryRun (the default) lists what would change. A real restore
   * verifies the snapshot, takes a safety snapshot of the current data/, then copies files back
   * with their modes; files not in the snapshot are kept unless deleteExtra. Refused (409) while
   * a backup, snapshot or restore runs. Neo4j is left alone.
   */
  async restoreSnapshot(id, { dryRun = true, deleteExtra = false } = {}) {
    snaps.assertSnapshotId(id);
    await this.initialize();
    this.assertIdle();
    this.restoring = true;
    return this.restoreSteps(id, { dryRun: dryRun !== false, deleteExtra: deleteExtra === true })
      .finally(() => { this.restoring = false; });
  }

  async restoreSteps(id, { dryRun, deleteExtra }) {
    const root = this.snapshotRoot();
    const verification = await snaps.verifySnapshot(root, id);
    const plan = await snaps.planRestore({ dataDir: this.dataDir, root, id, excludePaths: this.snapshotExcludePaths() });
    const neo4jExport = this.neo4jPairing(plan.neo4j);

    if (dryRun) {
      return {
        success: true,
        dryRun: true,
        snapshotId: id,
        verification: { ok: verification.ok, missing: verification.missing, changed: verification.changed, extra: verification.extra },
        add: plan.add,
        update: plan.update,
        unchanged: plan.unchanged,
        extra: plan.extra,
        merge: plan.merge,
        preserved: plan.preserved,
        deleteExtra,
        neo4jExport
      };
    }

    if (!verification.ok) throw new HttpError(422, `Snapshot ${id} failed verification; restore refused`);

    this.log(`Restoring data/ from snapshot ${id}: taking a safety snapshot first...`);
    const safety = await this.createDataSnapshot({
      reason: 'pre-restore',
      neo4j: { status: 'skipped', reason: `Safety snapshot taken before restoring ${id}` }
    });
    if (!safety.verification.ok) throw new HttpError(500, `Safety snapshot ${safety.id} failed verification; restore refused`);

    const summary = await snaps.applyRestore({ dataDir: this.dataDir, root, id, plan, deleteExtra });
    this.log(`Restored snapshot ${id}: ${summary.added} added, ${summary.updated} updated, ${summary.deleted} deleted, ${summary.mergedLines} record log lines merged, ${summary.errors.length} errors (safety snapshot ${safety.id})`,
      summary.errors.length ? 'warning' : 'success');
    const records = await this.restoreRecords();

    // backup.json may have come back with the rest
    this.config = await this.loadConfig();
    await this.startSchedule();

    return {
      success: summary.errors.length === 0,
      dryRun: false,
      snapshotId: id,
      safetySnapshotId: safety.id,
      ...summary,
      records,
      neo4jExport,
      restartRecommended: true
    };
  }

  // The record store reads the restored files again; own records are pinned again on the IPFS node in the
  // background, after the restore has answered. A failure here is reported in the result; the files are
  // restored either way.
  async restoreRecords() {
    const records = this.records || require('./federation/records/record-restore').getRecordRestore();
    const result = await records.afterRestore().catch(err => ({ error: err.message }));
    // Canon documents are append-only files like records: the canon store reads its log again
    await require('./federation/canons/canon-store').getCanonStore().reload()
      .catch(err => this.log(`Canon documents were not reloaded after the restore: ${err.message}`, 'warning'));
    if (result.error) this.log(`Published records were not reloaded after the restore: ${result.error}`, 'warning');
    else if (result.repin === 'skipped') this.log(`Own published records were not pinned again: ${result.reason}`, 'warning');
    // Plugin statements (ADR 0023) are read again too, and the owner's own pinned again in the background (ADR 0033)
    const statementsReloaded = await require('./plugin-manager/statements/statement-store').getStatementStore().reload()
      .then(() => true, err => this.log(`Plugin statements were not reloaded after the restore: ${err.message}`, 'warning'));
    if (statementsReloaded) (this.statementPins || require('./plugin-manager/statements/statement-pins').getStatementPins()).afterRestore();
    return result;
  }

  // The scheduler job for the current config; enabled and schedule come from backup.json.
  jobDefinition() {
    return {
      id: BACKUP_JOB,
      name: 'Backup (data snapshot + Neo4j export)',
      owner: 'core',
      schedule: scheduleFromConfig(this.config),
      enabled: this.config.enabled === true,
      ownsSettings: true,
      maxRuntimeMs: BACKUP_MAX_RUNTIME_MS,
      // Toggled from the Jobs page: persist it like POST /api/backup/toggle does
      onUpdate: async ({ enabled }) => {
        if (enabled === undefined || enabled === this.config.enabled) return;
        this.config.enabled = enabled;
        await this.saveConfig(this.config);
        this.log(`Automated backups ${enabled ? 'enabled' : 'disabled'} from Jobs`);
        broadcast('backup:toggled', { enabled });
      },
      run: async () => {
        const result = await this.runSnapshot({ reason: 'scheduled', fromJob: true });
        if (result.busy) {
          this.log(`Scheduled backup skipped: ${result.error}`, 'warning');
          return;
        }
        if (!result.success) throw new Error(result.error || 'Snapshot failed');
      }
    };
  }

  // Registers (or refreshes) the backup job from the current config.
  async startSchedule() {
    await this.initialize();
    const job = this.scheduler.register(this.jobDefinition());
    this.log(`Backup schedule: ${this.config.schedule} at ${this.config.time} (${job.enabled ? 'enabled' : 'disabled'})`);
    return { success: true, nextRun: job.nextRun };
  }

  // Removes the backup job (shutdown).
  async stopSchedule() {
    if (this.scheduler.unregister(BACKUP_JOB)) this.log('Backup schedule stopped');
    return { success: true };
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
  }

  log(message, level = 'info') {
    const emoji = {
      info: '📦',
      success: '✅',
      warning: '⚠️',
      error: '❌'
    }[level] || '📦';

    console.log(`${emoji} [Backup] ${message}`);
    broadcast('backup:log', { message, level, timestamp: new Date().toISOString() });
  }

  // Counts memories, users and relationships. Neo4j being down or a count query failing reports
  // healthy: false with the reason as message (and the query's error as error).
  async runHealthCheck() {
    const neo4j = this.graph();

    const isAvailable = await neo4j.isAvailable().catch(() => false);
    if (!isAvailable) {
      return {
        success: false,
        healthy: false,
        message: NEO4J_UNAVAILABLE
      };
    }

    const count = async (cypher) => toNumber((await neo4j.read(cypher))[0]?.count, 0);
    // A directed match counts each relationship once (an undirected one counts it from both ends)
    return Promise.all([
      count('MATCH (m:Memory) RETURN count(m) as count'),
      count('MATCH (u:User) RETURN count(u) as count'),
      count('MATCH ()-[r]->() RETURN count(r) as count')
    ]).then(
      ([memories, users, relationships]) => ({ success: true, healthy: true, stats: { memories, users, relationships } }),
      err => ({ success: false, healthy: false, message: `Health check query failed: ${err.message}`, error: err.message })
    );
  }
}

// The one instance the backup routes, the boot and the shutdown share
let shared = null;
const getBackupService = () => (shared ??= new BackupService());

module.exports = BackupService;
module.exports.scheduleFromConfig = scheduleFromConfig;
module.exports.BACKUP_JOB = BACKUP_JOB;
module.exports.NEO4J_UNAVAILABLE = NEO4J_UNAVAILABLE;
module.exports.getBackupService = getBackupService;
// Boot hook: registers the backup job from backup.json with the scheduler
module.exports.start = () => getBackupService().startSchedule();
// Shutdown hook: removes the backup job
module.exports.stop = () => shared?.stopSchedule();
