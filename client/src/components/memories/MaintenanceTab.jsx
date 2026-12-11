import { useState, useEffect } from 'react';
import { Save, X, RefreshCw, AlertTriangle, Database, Check } from 'lucide-react';
import toast from 'react-hot-toast';
import SnapshotsPanel from '../backup/SnapshotsPanel';
import { apiJson } from '../../utils/api';

// ============================================
// MAINTENANCE TAB COMPONENT (Database Backup)
// ============================================
function MaintenanceTab() {
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState([]);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [availableBackups, setAvailableBackups] = useState([]);
  const [selectedBackup, setSelectedBackup] = useState('');
  const [config, setConfig] = useState({
    schedule: 'daily',
    time: '02:00',
    backupPath: './backups/neo4j',
    retention: {
      keepDays: 7,
      archiveDays: 30,
    },
    compression: {
      enabled: true,
      afterDays: 7,
    },
  });

  const loadStatus = async () => {
    const res = await fetch('/api/backup/status');
    const data = await res.json();
    setStatus(data);
    if (data.config) {
      setConfig(data.config);
    }
    setLoading(false);
  };

  const loadHistory = async () => {
    const res = await fetch('/api/backup/history?limit=20');
    const data = await res.json();
    setHistory(data.backups || []);
  };

  const runHealthCheck = async () => {
    const res = await fetch('/api/backup/health');
    const data = await res.json();
    setHealth(data);
  };

  const loadAvailableBackups = async () => {
    const res = await fetch('/api/backup/list');
    const data = await res.json();
    if (data.success) {
      setAvailableBackups(data.backups || []);
      if (data.backups?.length > 0) {
        setSelectedBackup(data.backups[0].fileName);
      }
    }
  };

  useEffect(() => {
    loadStatus();
    loadHistory();
    runHealthCheck();
    loadAvailableBackups();
  }, []);

  const runRestore = async () => {
    if (!selectedBackup) {
      toast.error('Please select a backup to restore');
      return;
    }

    setRestoring(true);
    toast.loading('Restoring backup...', { id: 'restore-progress' });

    const data = await apiJson('/api/backup/restore', {
      method: 'POST',
      body: { fileName: selectedBackup },
    }).catch(err => ({ success: false, error: err.message }));

    toast.dismiss('restore-progress');
    setRestoring(false);

    if (data.success) {
      toast.success(`Restored ${data.stats.memories} memories, ${data.stats.users} users`);
      runHealthCheck();
    } else {
      toast.error(`Restore failed: ${data.error || data.errors?.join(', ')}`);
    }
  };

  const toggleBackups = async () => {
    const data = await apiJson('/api/backup/toggle', {
      method: 'POST',
      body: { enabled: !status?.enabled },
    }).catch(err => {
      toast.error(`Toggle failed: ${err.message}`);
      return null;
    });
    if (!data) return;
    toast.success(data.message);
    loadStatus();
  };

  const runBackup = async () => {
    setRunning(true);
    toast.loading('Backup started...', { id: 'backup-progress' });

    const data = await apiJson('/api/backup/run', { method: 'POST' }).catch(err => ({
      success: false,
      error: err.message,
    }));

    toast.dismiss('backup-progress');
    setRunning(false);

    if (data.success) {
      toast.success(`Backup complete (${formatBytes(data.size)})`);
      loadStatus();
      loadHistory();
    } else {
      toast.error(`Backup failed: ${data.error}`);
    }
  };

  const updateConfig = async () => {
    // Only this form's fields: snapshot and mirror settings are saved by SnapshotsPanel
    const { schedule, time, backupPath, retention, compression } = config;
    const data = await apiJson('/api/backup/config', {
      method: 'POST',
      body: { schedule, time, backupPath, retention, compression },
    }).catch(err => {
      toast.error(`Configuration not saved: ${err.message}`);
      return null;
    });
    if (!data) return;
    toast.success('Configuration updated');
    loadStatus();
  };

  const formatBytes = bytes => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
  };

  const formatDuration = ms => {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    return `${(ms / 60000).toFixed(1)}m`;
  };

  const formatDate = dateString => {
    if (!dateString) return 'Never';
    const date = new Date(dateString);
    return date.toLocaleString();
  };

  if (loading) {
    return (
      <div className="card text-center py-8">
        <RefreshCw size={24} className="mx-auto mb-2 animate-spin text-primary" />
        <p className="text-text-secondary">Loading backup status...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Database Maintenance</h2>
          <p className="text-sm text-text-secondary">
            Manage Neo4j database backups and system health
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={runHealthCheck} className="btn btn-secondary flex items-center gap-2">
            <Database size={16} />
            Health Check
          </button>
          <button
            onClick={runBackup}
            disabled={running}
            className="btn btn-primary flex items-center gap-2"
          >
            {running ? (
              <>
                <RefreshCw size={16} className="animate-spin" />
                Running...
              </>
            ) : (
              <>
                <Save size={16} />
                Backup Now
              </>
            )}
          </button>
        </div>
      </div>

      {/* Health Status */}
      {health && (
        <div
          className={`card ${health.healthy ? 'bg-success/10 border-success/20' : 'bg-error/10 border-error/20'}`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              {health.healthy ? (
                <Check size={24} className="text-success" />
              ) : (
                <AlertTriangle size={24} className="text-error" />
              )}
              <div>
                <h3 className="font-semibold text-text-primary">Database Health</h3>
                <p className="text-sm text-text-secondary">
                  {health.healthy
                    ? 'Neo4j is running and accessible'
                    : health.message || 'Database health check failed'}
                </p>
              </div>
            </div>
            {health.healthy && health.stats && (
              <div className="text-right text-sm text-text-secondary">
                <p>{health.stats.memories} memories</p>
                <p>{health.stats.users} users</p>
                <p>{health.stats.relationships} relationships</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Backup Status Card */}
      <div className="card">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="font-semibold text-text-primary">Automated Backups</h3>
            <p className="text-sm text-text-secondary">
              {status?.enabled ? `Scheduled ${status?.schedule} at ${status?.time}` : 'Disabled'}
            </p>
          </div>
          <button
            onClick={toggleBackups}
            className={`btn ${status?.enabled ? 'btn-success' : 'btn-secondary'}`}
          >
            {status?.enabled ? 'Enabled' : 'Disabled'}
          </button>
        </div>

        {/* Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
          <div className="bg-background rounded-lg p-3">
            <p className="text-2xl font-bold text-text-primary">
              {status?.metrics?.totalBackups || 0}
            </p>
            <p className="text-xs text-text-tertiary">Total Backups</p>
          </div>
          <div className="bg-background rounded-lg p-3">
            <p className="text-2xl font-bold text-text-primary">
              {formatBytes(status?.metrics?.totalSize || 0)}
            </p>
            <p className="text-xs text-text-tertiary">Total Size</p>
          </div>
          <div className="bg-background rounded-lg p-3">
            <p className="text-2xl font-bold text-success">{status?.metrics?.successCount || 0}</p>
            <p className="text-xs text-text-tertiary">Successful</p>
          </div>
          <div className="bg-background rounded-lg p-3">
            <p className="text-2xl font-bold text-error">{status?.metrics?.failCount || 0}</p>
            <p className="text-xs text-text-tertiary">Failed</p>
          </div>
        </div>

        {/* Schedule Info */}
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <span className="text-text-tertiary">Last Backup:</span>
            <span className="text-text-primary ml-2">{formatDate(status?.lastRun)}</span>
          </div>
          <div>
            <span className="text-text-tertiary">Next Backup:</span>
            <span className="text-text-primary ml-2">
              {status?.enabled ? formatDate(status?.nextRun) : 'Not scheduled'}
            </span>
          </div>
        </div>
      </div>

      <SnapshotsPanel />

      {/* Configuration */}
      <div className="card">
        <h3 className="font-semibold text-text-primary mb-4">Configuration</h3>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm text-text-secondary mb-1">Schedule</label>
              <select
                value={config.schedule}
                onChange={e => setConfig({ ...config, schedule: e.target.value })}
                className="form-input w-full"
              >
                <option value="manual">Manual Only</option>
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </div>
            <div>
              <label className="block text-sm text-text-secondary mb-1">Time (24-hour)</label>
              <input
                type="time"
                value={config.time}
                onChange={e => setConfig({ ...config, time: e.target.value })}
                disabled={config.schedule === 'manual' || config.schedule === 'hourly'}
                className="form-input w-full disabled:opacity-50"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-1">Backup Path</label>
            <input
              type="text"
              value={config.backupPath}
              onChange={e => setConfig({ ...config, backupPath: e.target.value })}
              className="form-input w-full font-mono text-sm"
            />
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className="block text-sm text-text-secondary mb-1">
                Keep Uncompressed (days)
              </label>
              <input
                type="number"
                value={config.retention.keepDays}
                onChange={e =>
                  setConfig({
                    ...config,
                    retention: { ...config.retention, keepDays: parseInt(e.target.value) },
                  })
                }
                className="form-input w-full"
              />
            </div>
            <div>
              <label className="block text-sm text-text-secondary mb-1">
                Archive Compressed (days)
              </label>
              <input
                type="number"
                value={config.retention.archiveDays}
                onChange={e =>
                  setConfig({
                    ...config,
                    retention: { ...config.retention, archiveDays: parseInt(e.target.value) },
                  })
                }
                className="form-input w-full"
              />
            </div>
            <div>
              <label className="block text-sm text-text-secondary mb-1">
                Compress After (days)
              </label>
              <input
                type="number"
                value={config.compression.afterDays}
                onChange={e =>
                  setConfig({
                    ...config,
                    compression: { ...config.compression, afterDays: parseInt(e.target.value) },
                  })
                }
                className="form-input w-full"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="compression-enabled"
              checked={config.compression.enabled}
              onChange={e =>
                setConfig({
                  ...config,
                  compression: { ...config.compression, enabled: e.target.checked },
                })
              }
              className="rounded"
            />
            <label htmlFor="compression-enabled" className="text-sm text-text-secondary">
              Enable automatic compression
            </label>
          </div>

          <button onClick={updateConfig} className="btn btn-primary">
            Save Configuration
          </button>
        </div>
      </div>

      {/* Backup History */}
      <div className="card">
        <h3 className="font-semibold text-text-primary mb-4">Backup History</h3>
        {history.length === 0 ? (
          <div className="text-center py-8 text-text-secondary">
            No backups yet. Run your first backup above.
          </div>
        ) : (
          <div className="space-y-2">
            {history.map((backup, i) => (
              <div
                key={i}
                className={`p-4 rounded-lg ${
                  backup.success ? 'bg-background' : 'bg-error/10 border border-error/20'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    {backup.success ? (
                      <Check size={20} className="text-success" />
                    ) : (
                      <X size={20} className="text-error" />
                    )}
                    <div>
                      <p className="text-sm font-medium text-text-primary">{backup.fileName}</p>
                      <p className="text-xs text-text-tertiary">{formatDate(backup.timestamp)}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    {backup.success ? (
                      <>
                        <p className="text-sm text-text-primary">{formatBytes(backup.size)}</p>
                        <p className="text-xs text-text-tertiary">
                          {formatDuration(backup.duration)}
                        </p>
                        {backup.stats && (
                          <p className="text-xs text-text-tertiary">
                            {backup.stats.users}U {backup.stats.memories}M{' '}
                            {backup.stats.interactions}I
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="text-xs text-error">{backup.error}</p>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Restore from Backup */}
      <div className="card">
        <h3 className="font-semibold text-text-primary mb-4">Restore from Backup</h3>
        <p className="text-sm text-text-secondary mb-4">
          Import memories from a backup file. This will merge with existing data (duplicates are
          skipped).
        </p>

        {availableBackups.length === 0 ? (
          <div className="text-center py-4 text-text-secondary">
            No backup files found. Create a backup first.
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="block text-sm text-text-secondary mb-1">Select Backup File</label>
              <select
                value={selectedBackup}
                onChange={e => setSelectedBackup(e.target.value)}
                className="form-input w-full"
              >
                {availableBackups.map(backup => (
                  <option key={backup.fileName} value={backup.fileName}>
                    {backup.fileName} ({formatBytes(backup.size)}) - {formatDate(backup.created)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-border">
              <p className="text-xs text-text-tertiary">
                {availableBackups.length} backup{availableBackups.length !== 1 ? 's' : ''} available
              </p>
              <button
                onClick={runRestore}
                disabled={restoring || !selectedBackup}
                className="btn btn-secondary flex items-center gap-2"
              >
                {restoring ? (
                  <>
                    <RefreshCw size={16} className="animate-spin" />
                    Restoring...
                  </>
                ) : (
                  <>
                    <Database size={16} />
                    Restore
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default MaintenanceTab;
