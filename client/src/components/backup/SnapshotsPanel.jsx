import React, { useCallback, useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  Eye,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { formatBytes, formatDate } from '../../utils/format';
import { Spinner } from '../ui';

const MAX_PATHS_SHOWN = 50;

// Editable copy of the snapshot and mirror settings (exclude patterns as one per line).
const toForm = settings => ({
  snapshotPath: settings.snapshots.path || '',
  keepLast: settings.snapshots.keepLast,
  keepDaily: settings.snapshots.keepDaily,
  keepWeekly: settings.snapshots.keepWeekly,
  exclude: (settings.snapshots.exclude || []).join('\n'),
  mirrorPath: settings.mirror.path || '',
  mirrorKeepLast: settings.mirror.keepLast,
  mirrorKeepDaily: settings.mirror.keepDaily,
  mirrorKeepWeekly: settings.mirror.keepWeekly,
});

const fromForm = form => ({
  snapshots: {
    path: form.snapshotPath.trim() || null,
    keepLast: Number(form.keepLast),
    keepDaily: Number(form.keepDaily),
    keepWeekly: Number(form.keepWeekly),
    exclude: form.exclude
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean),
  },
  mirror: {
    path: form.mirrorPath.trim() || null,
    keepLast: Number(form.mirrorKeepLast),
    keepDaily: Number(form.mirrorKeepDaily),
    keepWeekly: Number(form.mirrorKeepWeekly),
  },
});

const PathList = ({ title, paths, tone = 'text-text-secondary' }) => {
  if (!paths?.length) return null;
  return (
    <div>
      <p className={`text-xs font-semibold ${tone}`}>
        {title} ({paths.length})
      </p>
      <ul className="mt-1 max-h-32 overflow-y-auto rounded bg-background border border-border p-2 font-mono text-xs text-text-secondary">
        {paths.slice(0, MAX_PATHS_SHOWN).map(p => (
          <li key={p} className="truncate">
            {p}
          </li>
        ))}
        {paths.length > MAX_PATHS_SHOWN && (
          <li className="text-text-tertiary">…and {paths.length - MAX_PATHS_SHOWN} more</li>
        )}
      </ul>
    </div>
  );
};

const NumberField = ({ label, value, onChange, testId }) => {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm text-text-secondary mb-1">
        {label}
      </label>
      <input
        id={id}
        type="number"
        min="0"
        value={value}
        onChange={e => onChange(e.target.value)}
        className="form-input w-full"
        data-testid={testId}
      />
    </div>
  );
};

const VerifiedBadge = ({ snapshot }) => {
  if (snapshot.error) return <span className="badge badge-danger">unreadable</span>;
  return snapshot.verified ? (
    <span className="badge badge-success flex items-center gap-1">
      <ShieldCheck size={12} /> verified
    </span>
  ) : (
    <span className="badge badge-danger">not verified</span>
  );
};

// What a restore did with the published records: reloaded, and own ones pinned again on IPFS
const recordsNote = records => {
  if (!records) return null;
  if (records.error) return `Published records were not reloaded: ${records.error}`;
  if (!records.own) return null;
  if (records.skipped) return `Own published records were not pinned again: ${records.skipped}.`;
  const failed = records.failed ? ` (${records.failed} failed)` : '';
  return `Own published records pinned again on IPFS: ${records.repinned} of ${records.own}${failed}.`;
};

const Neo4jNote = ({ neo4j }) =>
  neo4j?.status === 'ok' ? (
    <span className="text-text-tertiary">Neo4j: {neo4j.fileName}</span>
  ) : (
    <span className="text-warning">Neo4j skipped{neo4j?.reason ? `: ${neo4j.reason}` : ''}</span>
  );

// Full snapshots of data/ (wallets, keys, chats, settings, plugin data) plus the Neo4j export.
export default function SnapshotsPanel() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(null);
  // { id, kind: 'verify' | 'dry-run' | 'restore' | 'restored' | 'delete', result }
  const [panel, setPanel] = useState(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleteExtra, setDeleteExtra] = useState(false);

  const load = useCallback(async () => {
    const res = await apiJson('/api/backup/snapshots').catch(err => {
      toast.error(`Snapshots: ${err.message}`);
      return null;
    });
    if (!res) return;
    setData(res);
    setForm(prev => prev ?? toForm(res.settings));
  }, []);

  // Load now, and again once the owner unlocks (a locked first load answers 401)
  useEffect(() => {
    load();
    window.addEventListener('void:owner-changed', load);
    return () => window.removeEventListener('void:owner-changed', load);
  }, [load]);

  // Runs one request at a time; errors become a toast and resolve to null.
  const request = async (key, fn) => {
    setBusy(key);
    const result = await fn().catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(null);
    return result;
  };

  const openPanel = (id, kind, result = null) => {
    setPanel({ id, kind, result });
    setConfirmText('');
    setDeleteExtra(false);
  };

  const takeSnapshot = async () => {
    toast.loading('Taking snapshot...', { id: 'snapshot-progress' });
    const result = await request('take', () =>
      apiJson('/api/backup/snapshots', { method: 'POST', body: {} })
    );
    toast.dismiss('snapshot-progress');
    if (!result) return;
    const { files, linked, copied } = result.totals;
    toast.success(`Snapshot ${result.id}: ${files} files (${linked} linked, ${copied} copied)`);
    if (result.neo4j.status !== 'ok') toast(`Neo4j export skipped: ${result.neo4j.reason}`);
    if (result.mirror && !result.mirror.ok) toast.error(`Mirror failed: ${result.mirror.error}`);
    load();
  };

  const verify = async id => {
    const result = await request(`verify:${id}`, () =>
      apiJson(`/api/backup/snapshots/${encodeURIComponent(id)}/verify`)
    );
    if (!result) return;
    if (result.ok) toast.success(`Snapshot ${id} verified: ${result.checked} files match`);
    else toast.error(`Snapshot ${id} failed verification`);
    openPanel(id, 'verify', result);
    load();
  };

  const dryRun = async id => {
    const result = await request(`dry-run:${id}`, () =>
      apiJson(`/api/backup/snapshots/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        body: { dryRun: true },
      })
    );
    if (result) openPanel(id, 'dry-run', result);
  };

  const restore = async id => {
    toast.loading('Restoring data/...', { id: 'snapshot-restore' });
    const result = await request(`restore:${id}`, () =>
      apiJson(`/api/backup/snapshots/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        body: { dryRun: false, deleteExtra },
      })
    );
    toast.dismiss('snapshot-restore');
    if (!result) return;
    if (result.success)
      toast.success(`Restored ${id}: restart void-server to load the restored data`);
    else toast.error(`Restore finished with ${result.errors.length} error(s)`);
    openPanel(id, 'restored', result);
    load();
  };

  const remove = async id => {
    const result = await request(`delete:${id}`, () =>
      apiJson(`/api/backup/snapshots/${encodeURIComponent(id)}`, { method: 'DELETE' })
    );
    if (!result) return;
    toast.success(`Deleted snapshot ${id}`);
    setPanel(null);
    load();
  };

  const saveSettings = async () => {
    const result = await request('settings', () =>
      apiJson('/api/backup/config', { method: 'POST', body: fromForm(form) })
    );
    if (!result) return;
    toast.success('Snapshot settings saved');
    setForm(toForm({ snapshots: result.config.snapshots, mirror: result.config.mirror }));
    load();
  };

  if (!data || !form) {
    return (
      <div className="card text-center py-8" data-testid="snapshots-panel">
        <Spinner size={24} className="mb-2" />
        <p className="text-text-secondary">Loading snapshots...</p>
      </div>
    );
  }

  const last = data.last;
  const setField = field => value => setForm({ ...form, [field]: value });

  const renderPanel = snapshot => {
    if (panel?.id !== snapshot.id) return null;
    const { kind, result } = panel;
    const close = (
      <button
        onClick={() => setPanel(null)}
        className="text-text-tertiary hover:text-text-primary"
        aria-label="Close"
        data-testid={`snapshot-panel-close-${snapshot.id}`}
      >
        <X size={16} />
      </button>
    );

    if (kind === 'verify') {
      return (
        <div className="mt-3 p-3 rounded bg-surface-raised border border-border space-y-2">
          <div className="flex items-center justify-between">
            <p className={`text-sm font-semibold ${result.ok ? 'text-success' : 'text-error'}`}>
              {result.ok
                ? `All ${result.checked} files match the manifest`
                : 'The snapshot does not match its manifest'}
            </p>
            {close}
          </div>
          <PathList title="Missing" paths={result.missing} tone="text-error" />
          <PathList title="Changed" paths={result.changed} tone="text-error" />
          <PathList title="Extra" paths={result.extra} tone="text-warning" />
        </div>
      );
    }

    if (kind === 'dry-run') {
      return (
        <div
          className="mt-3 p-3 rounded bg-surface-raised border border-border space-y-2"
          data-testid={`snapshot-dry-run-result-${snapshot.id}`}
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-text-primary">
              Restoring would add {result.add.length}, update {result.update.length} and keep{' '}
              {result.unchanged} unchanged file(s)
            </p>
            {close}
          </div>
          {!result.verification.ok && (
            <p className="text-sm text-error">
              This snapshot failed verification, so a restore will be refused.
            </p>
          )}
          <PathList title="Would add" paths={result.add} tone="text-success" />
          <PathList title="Would update" paths={result.update} tone="text-warning" />
          <PathList
            title="Not in the snapshot (kept unless you choose to delete them)"
            paths={result.extra}
          />
          <PathList
            title="Would gain the snapshot's missing lines"
            paths={result.merge?.map(
              m => `${m.path} (+${m.lines} line${m.lines === 1 ? '' : 's'})`
            )}
            tone="text-success"
          />
          <PathList
            title="Left alone (the audit log and published records are append-only)"
            paths={result.preserved}
          />
          <p className="text-xs text-text-tertiary">{result.neo4jExport.note}</p>
        </div>
      );
    }

    if (kind === 'restore') {
      return (
        <div
          className="mt-3 p-3 rounded bg-error/10 border border-error/20 space-y-3"
          data-testid={`snapshot-restore-confirm-${snapshot.id}`}
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-error flex items-center gap-2">
              <AlertTriangle size={16} /> Restore data/ from this snapshot
            </p>
            {close}
          </div>
          <p className="text-sm text-text-secondary">
            Files in data/ are overwritten with the snapshot&apos;s copies, including wallets and
            the owner key. A safety snapshot of the current data/ is taken first. Neo4j is not
            restored:{' '}
            {snapshot.neo4j?.status === 'ok'
              ? `restore ${snapshot.neo4j.fileName} under Restore from Backup if you need the graph from the same moment.`
              : 'this snapshot has no Neo4j export.'}{' '}
            Restart void-server afterwards.
          </p>
          <label className="flex items-center gap-2 text-sm text-text-secondary">
            <input
              type="checkbox"
              checked={deleteExtra}
              onChange={e => setDeleteExtra(e.target.checked)}
              data-testid="snapshot-restore-delete-extra"
            />
            Also delete files that are not in the snapshot
          </label>
          <div>
            <label
              htmlFor="snapshot-restore-confirm"
              className="block text-sm text-text-secondary mb-1"
            >
              Type <span className="font-mono text-text-primary">{snapshot.id}</span> to confirm
            </label>
            <input
              id="snapshot-restore-confirm"
              type="text"
              value={confirmText}
              onChange={e => setConfirmText(e.target.value)}
              className="form-input w-full font-mono text-sm"
              autoComplete="off"
              data-testid="snapshot-restore-confirm-input"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button onClick={() => setPanel(null)} className="btn btn-secondary">
              Cancel
            </button>
            <button
              onClick={() => restore(snapshot.id)}
              disabled={confirmText !== snapshot.id || Boolean(busy)}
              className="btn btn-danger flex items-center gap-2 disabled:opacity-50"
              data-testid="snapshot-restore-confirm-button"
            >
              <RotateCcw size={16} />
              Restore
            </button>
          </div>
        </div>
      );
    }

    if (kind === 'restored') {
      return (
        <div className="mt-3 p-3 rounded bg-surface-raised border border-border space-y-2">
          <div className="flex items-center justify-between">
            <p
              className={`text-sm font-semibold ${result.success ? 'text-success' : 'text-error'}`}
            >
              Added {result.added}, updated {result.updated}, deleted {result.deleted}, merged{' '}
              {result.mergedLines ?? 0} record log line(s); kept {result.keptExtra} file(s) not in
              the snapshot
            </p>
            {close}
          </div>
          {recordsNote(result.records) && (
            <p className="text-xs text-text-secondary">{recordsNote(result.records)}</p>
          )}
          <p className="text-xs text-text-secondary">
            Safety snapshot of the previous data/:{' '}
            <span className="font-mono">{result.safetySnapshotId}</span>. Restart void-server to
            load the restored files.
          </p>
          <PathList
            title="Errors"
            paths={result.errors.map(e => `${e.path}: ${e.error}`)}
            tone="text-error"
          />
          <p className="text-xs text-text-tertiary">{result.neo4jExport.note}</p>
        </div>
      );
    }

    if (kind === 'delete') {
      return (
        <div className="mt-3 p-3 rounded bg-error/10 border border-error/20 flex items-center justify-between gap-3">
          <p className="text-sm text-text-secondary">
            Delete this snapshot? This cannot be undone.
          </p>
          <div className="flex gap-2">
            <button onClick={() => setPanel(null)} className="btn btn-secondary">
              Cancel
            </button>
            <button
              onClick={() => remove(snapshot.id)}
              disabled={Boolean(busy)}
              className="btn btn-danger flex items-center gap-2"
              data-testid="snapshot-delete-confirm-button"
            >
              <Trash2 size={16} />
              Delete
            </button>
          </div>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="card space-y-4" data-testid="snapshots-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex-1 min-w-64">
          <h3 className="font-semibold text-text-primary flex items-center gap-2">
            <Archive size={18} className="text-primary" /> Full Snapshots
          </h3>
          <p className="text-sm text-text-secondary">
            A copy of data/ (wallets, owner and secret keys, chats, prompts, settings, plugin data)
            plus the Neo4j export, verified after every run. Scheduled backups take one
            automatically. Stored in{' '}
            <span className="font-mono text-xs break-all">{data.root}</span>
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            onClick={load}
            className="btn btn-secondary"
            aria-label="Refresh snapshots"
            data-testid="snapshot-refresh-button"
          >
            <RefreshCw size={16} />
          </button>
          <button
            onClick={takeSnapshot}
            disabled={Boolean(busy) || data.running || data.restoring}
            className="btn btn-primary flex items-center gap-2"
            data-testid="snapshot-take-button"
          >
            {busy === 'take' || data.running ? <Spinner size={16} inline /> : <Archive size={16} />}
            Take Snapshot
          </button>
        </div>
      </div>

      {last && (
        <div
          className={`p-3 rounded text-sm ${last.success ? 'bg-background' : 'bg-error/10 border border-error/20'}`}
          data-testid="snapshot-last-result"
        >
          <p className="text-text-primary">
            Last run: {last.success ? `snapshot ${last.id}` : `failed (${last.error})`} at{' '}
            {formatDate(last.finishedAt)}
          </p>
          {last.success && (
            <p className="text-xs">
              <Neo4jNote neo4j={last.neo4j} />
              {last.mirror && (
                <span className={last.mirror.ok ? 'text-text-tertiary' : 'text-error'}>
                  {' · '}
                  {last.mirror.ok ? 'mirrored' : `mirror failed: ${last.mirror.error}`}
                </span>
              )}
            </p>
          )}
        </div>
      )}

      {data.snapshots.length === 0 ? (
        <div className="text-center py-6 text-text-secondary">No snapshots yet.</div>
      ) : (
        <div className="space-y-2" data-testid="snapshot-list">
          {data.snapshots.map(snapshot => (
            <div
              key={snapshot.id}
              className="p-3 rounded-lg bg-background border border-border"
              data-testid={`snapshot-item-${snapshot.id}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm text-text-primary">{snapshot.id}</span>
                    <VerifiedBadge snapshot={snapshot} />
                    {snapshot.reason && <span className="badge badge-info">{snapshot.reason}</span>}
                  </div>
                  <p className="text-xs text-text-tertiary">
                    {formatDate(snapshot.createdAt)} · {snapshot.files ?? 0} files ·{' '}
                    {formatBytes(snapshot.bytes)} · {snapshot.linked ?? 0} linked,{' '}
                    {snapshot.copied ?? 0} copied
                  </p>
                  <p className="text-xs">
                    <Neo4jNote neo4j={snapshot.neo4j} />
                  </p>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <button
                    onClick={() => verify(snapshot.id)}
                    disabled={Boolean(busy)}
                    className="btn btn-secondary flex items-center gap-1 text-sm"
                    data-testid={`snapshot-verify-${snapshot.id}`}
                  >
                    {busy === `verify:${snapshot.id}` ? (
                      <Spinner size={14} inline />
                    ) : (
                      <Check size={14} />
                    )}
                    Verify
                  </button>
                  <button
                    onClick={() => dryRun(snapshot.id)}
                    disabled={Boolean(busy)}
                    className="btn btn-secondary flex items-center gap-1 text-sm"
                    data-testid={`snapshot-dry-run-${snapshot.id}`}
                  >
                    <Eye size={14} />
                    Dry Run
                  </button>
                  <button
                    onClick={() => openPanel(snapshot.id, 'restore')}
                    disabled={Boolean(busy) || !snapshot.verified}
                    className="btn btn-warning flex items-center gap-1 text-sm disabled:opacity-50"
                    data-testid={`snapshot-restore-${snapshot.id}`}
                  >
                    <RotateCcw size={14} />
                    Restore
                  </button>
                  <button
                    onClick={() => openPanel(snapshot.id, 'delete')}
                    disabled={Boolean(busy)}
                    className="btn btn-secondary flex items-center gap-1 text-sm"
                    aria-label={`Delete snapshot ${snapshot.id}`}
                    data-testid={`snapshot-delete-${snapshot.id}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              {renderPanel(snapshot)}
            </div>
          ))}
        </div>
      )}

      <div className="pt-4 border-t border-border space-y-4" data-testid="snapshot-settings">
        <h4 className="font-semibold text-text-primary">Snapshot Settings</h4>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <NumberField
            label="Keep last"
            value={form.keepLast}
            onChange={setField('keepLast')}
            testId="snapshot-keep-last-input"
          />
          <NumberField
            label="Keep daily"
            value={form.keepDaily}
            onChange={setField('keepDaily')}
            testId="snapshot-keep-daily-input"
          />
          <NumberField
            label="Keep weekly"
            value={form.keepWeekly}
            onChange={setField('keepWeekly')}
            testId="snapshot-keep-weekly-input"
          />
        </div>
        <p className="text-xs text-text-tertiary">
          The newest snapshot is never pruned. Daily and weekly keep the newest snapshot of each
          recent day or week (UTC).
        </p>
        <div>
          <label htmlFor="snapshot-path" className="block text-sm text-text-secondary mb-1">
            Snapshot directory (optional; defaults to beside the Neo4j backups)
          </label>
          <input
            id="snapshot-path"
            type="text"
            value={form.snapshotPath}
            onChange={e => setField('snapshotPath')(e.target.value)}
            placeholder={data.root}
            className="form-input w-full font-mono text-sm"
            data-testid="snapshot-path-input"
          />
        </div>
        <div>
          <label htmlFor="snapshot-exclude" className="block text-sm text-text-secondary mb-1">
            Extra excludes (one pattern per line, e.g. video-downloads/ or *.bak)
          </label>
          <textarea
            id="snapshot-exclude"
            value={form.exclude}
            onChange={e => setField('exclude')(e.target.value)}
            rows={3}
            className="form-input w-full font-mono text-sm"
            data-testid="snapshot-exclude-input"
          />
        </div>

        <h4 className="font-semibold text-text-primary">Mirror</h4>
        <p className="text-xs text-text-tertiary">
          After each verified snapshot, copy it to another directory (an external drive, say). The
          mirror holds your wallet and owner keys: keep it somewhere only you can read. A failed
          mirror never fails the snapshot.
        </p>
        <div>
          <label htmlFor="snapshot-mirror-path" className="block text-sm text-text-secondary mb-1">
            Mirror directory (absolute; leave empty to turn off)
          </label>
          <input
            id="snapshot-mirror-path"
            type="text"
            value={form.mirrorPath}
            onChange={e => setField('mirrorPath')(e.target.value)}
            className="form-input w-full font-mono text-sm"
            data-testid="snapshot-mirror-path-input"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <NumberField
            label="Mirror keep last"
            value={form.mirrorKeepLast}
            onChange={setField('mirrorKeepLast')}
            testId="snapshot-mirror-keep-last-input"
          />
          <NumberField
            label="Mirror keep daily"
            value={form.mirrorKeepDaily}
            onChange={setField('mirrorKeepDaily')}
            testId="snapshot-mirror-keep-daily-input"
          />
          <NumberField
            label="Mirror keep weekly"
            value={form.mirrorKeepWeekly}
            onChange={setField('mirrorKeepWeekly')}
            testId="snapshot-mirror-keep-weekly-input"
          />
        </div>
        <button
          onClick={saveSettings}
          disabled={Boolean(busy)}
          className="btn btn-primary flex items-center gap-2"
          data-testid="snapshot-settings-save"
        >
          <Save size={16} />
          Save Snapshot Settings
        </button>
      </div>
    </div>
  );
}
