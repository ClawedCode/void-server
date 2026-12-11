/**
 * Database Backup Service
 *
 * Manages automated Neo4j database backups. The schedule in backup.json (manual, hourly, daily
 * or weekly at a time) runs as the "backup" scheduler job, which this service owns: toggling it
 * from the Jobs page writes through to backup.json, and its schedule is edited here.
 */

const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');
const { DATA_DIR, dataPath } = require('../utils/data-dir');
const EventEmitter = require('events');
const { broadcast } = require('../utils/broadcast');
const { Neo4jService } = require('./neo4j-service');
const { writeJsonAtomic } = require('../lib/atomic-json');
const { getScheduler } = require('./scheduler');
const { parseCron } = require('../lib/cron');

const BACKUP_JOB = 'backup';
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

// Known nested config fields and their validators.
const NESTED_FIELDS = {
  retention: { keepDays: isDayCount, archiveDays: isDayCount },
  compression: { enabled: (v) => typeof v === 'boolean', afterDays: isDayCount }
};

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
      picked[field] = value;
    }
    updates[section] = picked;
  }

  return { updates };
}

class BackupService extends EventEmitter {
  constructor({ scheduler } = {}) {
    super();
    this.scheduler = scheduler || getScheduler();

    this.configDir = DATA_DIR;
    this.configFile = path.join(this.configDir, 'backup.json');
    this.historyFile = path.join(this.configDir, 'backup-history.json');

    this.config = null;
    this.isRunning = false;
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
      backupPath: dataPath('backups', 'neo4j'),
      retention: {
        keepDays: 7,
        archiveDays: 30
      },
      compression: {
        enabled: true,
        afterDays: 7
      }
    };

    const content = await fs.readFile(this.configFile, 'utf8').catch(() => null);
    if (!content) {
      await this.saveConfig(defaultConfig);
      return defaultConfig;
    }

    return { ...defaultConfig, ...JSON.parse(content) };
  }

  async saveConfig(config) {
    await writeJsonAtomic(this.configFile, config);
    this.config = config;
    this.emit('config:updated', config);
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

    if (updates.backupPath) {
      await fs.mkdir(updates.backupPath, { recursive: true });
    }

    this.config = {
      ...this.config,
      ...updates,
      retention: { ...this.config.retention, ...updates.retention },
      compression: { ...this.config.compression, ...updates.compression }
    };
    await this.saveConfig(this.config);
    await this.startSchedule();

    return {
      success: true,
      config: this.config
    };
  }

  async runBackup() {
    await this.initialize();

    this.isRunning = true;
    this.lastRun = new Date().toISOString();
    broadcast('backup:started', { timestamp: this.lastRun });

    this.log('Starting database backup...');

    const startTime = Date.now();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const backupFileName = `backup_${timestamp}.json`;
    const backupPath = path.join(this.config.backupPath, backupFileName);

    let result = {
      success: false,
      timestamp: this.lastRun,
      fileName: backupFileName,
      path: backupPath,
      duration: 0,
      size: 0,
      error: null,
      stats: {}
    };

    const neo4j = new Neo4jService();

    const isAvailable = await neo4j.isAvailable().catch(() => false);
    if (!isAvailable) {
      result.error = 'Neo4j is not available';
      result.duration = Date.now() - startTime;
      this.log(`Backup failed: ${result.error}`, 'error');
      await this.addToHistory(result);
      this.isRunning = false;
      broadcast('backup:completed', result);
      return result;
    }

    await fs.mkdir(this.config.backupPath, { recursive: true });

    const data = {
      metadata: {
        exportedAt: new Date().toISOString(),
        version: '1.1'
      },
      users: [],
      memories: [],
      interactions: [],
      conversations: [],
      mentions: [],
      relations: []
    };

    const userResults = await neo4j.read('MATCH (u:User) RETURN u ORDER BY u.handle').catch(() => []);
    data.users = userResults.map(r => this.normalizeProperties(r.u.properties));

    const memoryResults = await neo4j.read('MATCH (m:Memory) RETURN m ORDER BY m.timestamp DESC').catch(() => []);
    data.memories = memoryResults.map(r => this.normalizeProperties(r.m.properties));

    const interactionResults = await neo4j.read(`
      MATCH (u:User)-[r:INTERACTED_WITH]->(s:User)
      RETURN u.handle as user, s.handle as system, properties(r) as relationship
    `).catch(() => []);
    data.interactions = interactionResults.map(r => ({
      from: r.user,
      to: r.system,
      ...this.normalizeProperties(r.relationship)
    }));

    const conversationResults = await neo4j.read('MATCH (c:Conversation) RETURN c').catch(() => []);
    data.conversations = conversationResults.map(r => this.normalizeProperties(r.c.properties));

    // Export MENTIONS relationships (Memory -> User)
    const mentionResults = await neo4j.read(`
      MATCH (m:Memory)-[r:MENTIONS]->(u:User)
      RETURN m.id as memoryId, u.handle as userHandle, properties(r) as props
    `).catch(() => []);
    data.mentions = mentionResults.map(r => ({
      memoryId: r.memoryId,
      userHandle: r.userHandle,
      ...this.normalizeProperties(r.props || {})
    }));

    // Export RELATES_TO relationships (Memory -> Memory)
    const relationResults = await neo4j.read(`
      MATCH (m1:Memory)-[r:RELATES_TO]->(m2:Memory)
      RETURN m1.id as fromId, m2.id as toId, properties(r) as props
    `).catch(() => []);
    data.relations = relationResults.map(r => ({
      fromId: r.fromId,
      toId: r.toId,
      ...this.normalizeProperties(r.props || {})
    }));

    await neo4j.close();

    const jsonContent = JSON.stringify(data, null, 2);
    await fs.writeFile(backupPath, jsonContent);

    const stats = await fs.stat(backupPath);
    const duration = Date.now() - startTime;

    result = {
      success: true,
      timestamp: this.lastRun,
      fileName: backupFileName,
      path: backupPath,
      duration,
      size: stats.size,
      error: null,
      stats: {
        users: data.users.length,
        memories: data.memories.length,
        interactions: data.interactions.length,
        conversations: data.conversations.length,
        mentions: data.mentions.length,
        relations: data.relations.length
      }
    };

    this.log(`Backup complete: ${backupFileName} (${this.formatBytes(stats.size)})`);
    this.log(`   Users: ${data.users.length}, Memories: ${data.memories.length}, Mentions: ${data.mentions.length}, Relations: ${data.relations.length}`);

    await this.runMaintenance();

    await this.addToHistory(result);

    this.isRunning = false;
    broadcast('backup:completed', result);

    return result;
  }

  async restoreBackup(backupData, options = {}) {
    await this.initialize();

    const { clearExisting = false } = options;
    this.log('Starting database restore...');
    broadcast('restore:started', { timestamp: new Date().toISOString() });

    const startTime = Date.now();
    const result = {
      success: false,
      duration: 0,
      stats: {
        users: 0,
        memories: 0,
        interactions: 0,
        conversations: 0,
        mentions: 0,
        relations: 0
      },
      errors: []
    };

    const neo4j = new Neo4jService();
    const isAvailable = await neo4j.isAvailable().catch(() => false);
    if (!isAvailable) {
      result.errors.push('Neo4j is not available');
      result.duration = Date.now() - startTime;
      this.log(`Restore failed: Neo4j not available`, 'error');
      broadcast('restore:completed', result);
      return result;
    }

    // Optionally clear existing data
    if (clearExisting) {
      this.log('Clearing existing data...');
      await neo4j.write('MATCH (n) DETACH DELETE n').catch(err => {
        result.errors.push(`Failed to clear data: ${err.message}`);
      });
    }

    // Restore Users
    if (backupData.users?.length > 0) {
      this.log(`Restoring ${backupData.users.length} users...`);
      for (const user of backupData.users) {
        await neo4j.write(`
          MERGE (u:User {handle: $handle})
          SET u += $props
        `, { handle: user.handle, props: user }).catch(err => {
          result.errors.push(`User ${user.handle}: ${err.message}`);
        });
        result.stats.users++;
      }
    }

    // Restore Memories
    if (backupData.memories?.length > 0) {
      this.log(`Restoring ${backupData.memories.length} memories...`);
      for (const memory of backupData.memories) {
        await neo4j.write(`
          MERGE (m:Memory {id: $id})
          SET m += $props
        `, { id: memory.id, props: memory }).catch(err => {
          result.errors.push(`Memory ${memory.id}: ${err.message}`);
        });
        result.stats.memories++;
      }
    }

    // Restore Conversations
    if (backupData.conversations?.length > 0) {
      this.log(`Restoring ${backupData.conversations.length} conversations...`);
      for (const conv of backupData.conversations) {
        await neo4j.write(`
          MERGE (c:Conversation {id: $id})
          SET c += $props
        `, { id: conv.id, props: conv }).catch(err => {
          result.errors.push(`Conversation ${conv.id}: ${err.message}`);
        });
        result.stats.conversations++;
      }
    }

    // Restore INTERACTED_WITH relationships
    if (backupData.interactions?.length > 0) {
      this.log(`Restoring ${backupData.interactions.length} interactions...`);
      for (const interaction of backupData.interactions) {
        const { from, to, ...props } = interaction;
        await neo4j.write(`
          MATCH (u1:User {handle: $from})
          MATCH (u2:User {handle: $to})
          MERGE (u1)-[r:INTERACTED_WITH]->(u2)
          SET r += $props
        `, { from, to, props }).catch(err => {
          result.errors.push(`Interaction ${from}->${to}: ${err.message}`);
        });
        result.stats.interactions++;
      }
    }

    // Restore MENTIONS relationships
    if (backupData.mentions?.length > 0) {
      this.log(`Restoring ${backupData.mentions.length} mentions...`);
      for (const mention of backupData.mentions) {
        const { memoryId, userHandle, ...props } = mention;
        await neo4j.write(`
          MATCH (m:Memory {id: $memoryId})
          MATCH (u:User {handle: $userHandle})
          MERGE (m)-[r:MENTIONS]->(u)
          SET r += $props
        `, { memoryId, userHandle, props }).catch(err => {
          result.errors.push(`Mention ${memoryId}->${userHandle}: ${err.message}`);
        });
        result.stats.mentions++;
      }
    }

    // Restore RELATES_TO relationships
    if (backupData.relations?.length > 0) {
      this.log(`Restoring ${backupData.relations.length} relations...`);
      for (const relation of backupData.relations) {
        const { fromId, toId, ...props } = relation;
        await neo4j.write(`
          MATCH (m1:Memory {id: $fromId})
          MATCH (m2:Memory {id: $toId})
          MERGE (m1)-[r:RELATES_TO]->(m2)
          SET r += $props
        `, { fromId, toId, props }).catch(err => {
          result.errors.push(`Relation ${fromId}->${toId}: ${err.message}`);
        });
        result.stats.relations++;
      }
    }

    await neo4j.close();

    result.success = result.errors.length === 0;
    result.duration = Date.now() - startTime;

    this.log(`Restore complete: ${result.stats.users} users, ${result.stats.memories} memories, ${result.stats.mentions} mentions, ${result.stats.relations} relations`);
    if (result.errors.length > 0) {
      this.log(`   ${result.errors.length} errors occurred`, 'warning');
    }

    broadcast('restore:completed', result);
    return result;
  }

  async restoreFromFile(fileName) {
    await this.initialize();

    // Prevent path traversal - only allow basenames
    const sanitizedFileName = path.basename(fileName);
    const backupPath = path.join(this.config.backupPath, sanitizedFileName);
    const exists = await fs.access(backupPath).then(() => true).catch(() => false);
    if (!exists) {
      return { success: false, error: `Backup file not found: ${fileName}` };
    }

    let content = await fs.readFile(backupPath, 'utf8');

    // Handle gzipped files
    if (sanitizedFileName.endsWith('.gz')) {
      const buffer = await fs.readFile(backupPath);
      content = zlib.gunzipSync(buffer).toString('utf8');
    }

    const backupData = JSON.parse(content);
    return this.restoreBackup(backupData, { clearExisting: false });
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

  // The scheduler job for the current config; enabled and schedule come from backup.json.
  jobDefinition() {
    return {
      id: BACKUP_JOB,
      name: 'Neo4j backup',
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
        if (this.isRunning) {
          this.log('Scheduled backup skipped: a backup is already running', 'warning');
          return;
        }
        const result = await this.runBackup();
        if (!result.success) throw new Error(result.error || 'Backup failed');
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

  // Convert Neo4j Integer and DateTime types to plain JS values
  normalizeProperties(obj) {
    if (obj === null || obj === undefined) return obj;

    // Handle BigInt
    if (typeof obj === 'bigint') {
      return Number(obj);
    }

    if (typeof obj !== 'object') return obj;

    // Neo4j Integer (has low/high properties) - handle BigInt in low/high
    if ('low' in obj && 'high' in obj && Object.keys(obj).length === 2) {
      const low = typeof obj.low === 'bigint' ? Number(obj.low) : obj.low;
      return low;
    }

    // Neo4j DateTime (has year, month, day, etc.)
    if ('year' in obj && 'month' in obj && 'day' in obj) {
      const toNum = (val) => {
        if (val === null || val === undefined) return 0;
        if (typeof val === 'bigint') return Number(val);
        if (typeof val === 'object' && 'low' in val) {
          return typeof val.low === 'bigint' ? Number(val.low) : val.low;
        }
        return Number(val) || 0;
      };

      const year = toNum(obj.year);
      const month = toNum(obj.month);
      const day = toNum(obj.day);
      const hour = toNum(obj.hour);
      const minute = toNum(obj.minute);
      const second = toNum(obj.second);
      return new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString();
    }

    // Array
    if (Array.isArray(obj)) {
      return obj.map(item => this.normalizeProperties(item));
    }

    // Object - recursively normalize
    const normalized = {};
    for (const [key, value] of Object.entries(obj)) {
      normalized[key] = this.normalizeProperties(value);
    }
    return normalized;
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

  async runHealthCheck() {
    const neo4j = new Neo4jService();

    const isAvailable = await neo4j.isAvailable().catch(() => false);
    if (!isAvailable) {
      return {
        success: false,
        healthy: false,
        message: 'Neo4j is not available'
      };
    }

    // Helper to convert Neo4j integers to plain numbers
    const toNumber = (val) => {
      if (val === null || val === undefined) return 0;
      if (typeof val === 'object' && typeof val.toNumber === 'function') return val.toNumber();
      if (typeof val === 'object' && 'low' in val) return val.low;
      return Number(val) || 0;
    };

    const memoryCount = await neo4j.read('MATCH (m:Memory) RETURN count(m) as count').catch(() => [{ count: 0 }]);
    const userCount = await neo4j.read('MATCH (u:User) RETURN count(u) as count').catch(() => [{ count: 0 }]);
    const relationshipCount = await neo4j.read('MATCH ()-[r]-() RETURN count(r) as count').catch(() => [{ count: 0 }]);

    await neo4j.close();

    return {
      success: true,
      healthy: true,
      stats: {
        memories: toNumber(memoryCount[0]?.count),
        users: toNumber(userCount[0]?.count),
        relationships: toNumber(relationshipCount[0]?.count)
      }
    };
  }
}

module.exports = BackupService;
module.exports.scheduleFromConfig = scheduleFromConfig;
module.exports.BACKUP_JOB = BACKUP_JOB;
