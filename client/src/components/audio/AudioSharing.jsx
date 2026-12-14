import { useState, useEffect, useCallback } from 'react';
import { Download, Upload, RefreshCw, Radio, Users, BarChart3 } from 'lucide-react';
import toast from 'react-hot-toast';
import { copyText } from '../../utils/clipboard';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';

const Card = ({ title, icon, children, actions }) => {
  const IconComp = icon;
  return (
    <div className="bg-[var(--color-bg-secondary)] rounded-lg border border-[var(--color-border)]">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)]">
        <div className="flex items-center gap-2">
          <IconComp className="w-4 h-4 text-[var(--color-text-secondary)]" />
          <h3 className="text-sm font-medium text-[var(--color-text-primary)]">{title}</h3>
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
};

// Saves the export as a file: the way to hand it to a peer that cannot fetch from this server
const downloadExport = data => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `audio-export-${data.manifest.exportedAt.slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const StatRow = ({ label, value }) => (
  <div className="flex justify-between items-center py-1.5">
    <span className="text-sm text-[var(--color-text-secondary)]">{label}</span>
    <span className="text-sm font-medium text-[var(--color-text-primary)]">{value}</span>
  </div>
);

export default function AudioSharing() {
  const [stats, setStats] = useState(null);
  const [relayStatus, setRelayStatus] = useState(null);
  const [neo4jPeers, setNeo4jPeers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [syncing, setSyncing] = useState(null); // peerId being synced
  const [exportMood, setExportMood] = useState('');
  const [importJson, setImportJson] = useState('');
  const [dryRun, setDryRun] = useState(false);
  const [withSamples, setWithSamples] = useState(false);
  const [lastExport, setLastExport] = useState(null);
  const [lastImport, setLastImport] = useState(null);

  const fetchData = useCallback(async () => {
    // Relay status is optional: the page still works with federation relay off
    const loaded = await Promise.all([
      apiJson('/api/federation/audio/sync/stats', { requireSuccess: true }),
      apiJson('/api/federation/relay/status', { requireSuccess: true }).catch(() => null),
      apiJson('/api/federation/peers/neo4j'),
    ]).catch(err => {
      setLoadError(err);
      return null;
    });
    if (loaded) {
      const [statsRes, relayRes, peersRes] = loaded;
      setLoadError(null);
      setStats(statsRes.stats);
      setRelayStatus(relayRes);
      setNeo4jPeers(peersRes.peers || []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleExport = async () => {
    setExporting(true);
    const res = await apiJson('/api/federation/audio/export', {
      method: 'POST',
      body: { mood: exportMood || undefined, includeSampleFiles: withSamples },
      requireSuccess: true,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });

    setExporting(false);
    if (!res) return;

    setLastExport(res.data);
    toast.success(`Exported ${plural(res.data.manifest.count, 'track')}`);
  };

  const handlePublish = async () => {
    setPublishing(true);
    const res = await apiJson('/api/federation/audio/publish', {
      method: 'POST',
      body: { mood: exportMood || undefined },
      requireSuccess: true,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });

    setPublishing(false);
    if (!res) return;

    toast.success(`Published ${res.stored} tracks to relay`);
  };

  const handleImport = async () => {
    if (!importJson.trim()) {
      toast.error('Paste export JSON data first');
      return;
    }

    let exportData;
    const parsed = JSON.parse(importJson);
    exportData = parsed.data || parsed;

    setImporting(true);
    const res = await apiJson('/api/federation/audio/import', {
      method: 'POST',
      body: { exportData, dryRun },
      requireSuccess: true,
    }).catch(err => {
      // A failed import can still report counts and per-track errors
      if (err.data) setLastImport(err.data);
      toast.error(err.message);
      return null;
    });

    setImporting(false);
    if (!res) return;

    setLastImport(res);
    const action = dryRun ? 'Would import' : 'Imported';
    toast.success(`${action} ${res.imported} tracks for review (${res.skipped} duplicates)`);
    if (!dryRun) fetchData();
  };

  const handlePeerSync = async peerId => {
    setSyncing(peerId);
    const res = await apiJson(`/api/federation/audio/sync/${peerId}`, {
      method: 'POST',
      requireSuccess: true,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });

    setSyncing(null);
    if (!res) return;

    toast.success(`Synced ${res.imported} tracks for review (${res.skipped} duplicates)`);
    fetchData();
  };

  const loadImportFile = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) setImportJson(await file.text());
  };

  const copyExport = () => {
    if (!lastExport) return;
    copyText(JSON.stringify(lastExport, null, 2), { success: 'Export data copied to clipboard' });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-[var(--color-text-secondary)]">
        <Spinner size={20} inline className="mr-2" />
        Loading sync data...
      </div>
    );
  }

  if (loadError) {
    return (
      <LoadError title="Could not load audio sharing data" error={loadError} onRetry={fetchData} />
    );
  }

  const relayPeers = relayStatus?.peers || [];
  const relayPeerIds = new Set(relayPeers.map(p => p.serverId));

  return (
    <div className="space-y-4">
      {/* Sync Status */}
      <Card
        title="Sync Status"
        icon={BarChart3}
        actions={
          <button
            onClick={fetchData}
            className="p-1.5 rounded hover:bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        }
      >
        <div className="space-y-1">
          <StatRow label="Local tracks" value={stats?.totalLocal || 0} />
          <StatRow label="Federated tracks" value={stats?.totalFederated || 0} />
          <StatRow
            label="Relay"
            value={
              <span className={relayStatus?.connected ? 'text-success' : 'text-error'}>
                {relayStatus?.connected ? 'Connected' : 'Disconnected'}
              </span>
            }
          />
          <StatRow label="Known peers" value={neo4jPeers.length} />
          <StatRow label="Online now" value={relayPeers.length} />
          {stats?.bySource && Object.keys(stats.bySource).length > 0 && (
            <div className="mt-2 pt-2 border-t border-[var(--color-border)]">
              <p className="text-xs text-[var(--color-text-secondary)] mb-1">By source:</p>
              {Object.entries(stats.bySource).map(([src, count]) => (
                <StatRow key={src} label={src} value={count} />
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* Export */}
      <Card title="Export Tracks" icon={Upload}>
        <div className="space-y-3">
          <div>
            <label
              htmlFor="audio-export-mood"
              className="block text-xs text-[var(--color-text-secondary)] mb-1"
            >
              Filter by mood (optional)
            </label>
            <input
              id="audio-export-mood"
              type="text"
              value={exportMood}
              onChange={e => setExportMood(e.target.value)}
              placeholder="e.g. kavinsky-outrun"
              className="w-full px-3 py-1.5 text-sm rounded bg-[var(--color-bg-primary)] border border-[var(--color-border)] text-[var(--color-text-primary)] placeholder-[var(--color-text-tertiary)]"
            />
          </div>
          <label className="flex items-start gap-2 text-sm text-[var(--color-text-secondary)]">
            <input
              type="checkbox"
              checked={withSamples}
              onChange={e => setWithSamples(e.target.checked)}
              className="mt-1 rounded"
              data-testid="audio-export-with-samples"
            />
            <span>
              Include the sample files the tracks use, for a peer that cannot fetch them from this
              server (one reached only through the relay, or by hand)
            </span>
          </label>
          <div className="flex gap-2">
            <button
              onClick={handleExport}
              disabled={exporting}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded border border-[var(--color-border)] text-[var(--color-text-primary)] hover:border-[var(--color-text-secondary)] disabled:opacity-50"
            >
              {exporting ? <Spinner size={14} inline /> : <Upload className="w-3.5 h-3.5" />}
              Export
            </button>
            {relayStatus?.connected && relayStatus?.authenticated && (
              <button
                onClick={handlePublish}
                disabled={publishing}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded bg-highlight text-on-primary hover:opacity-90 disabled:opacity-50"
              >
                {publishing ? <Spinner size={14} inline /> : <Radio className="w-3.5 h-3.5" />}
                Publish to Relay
              </button>
            )}
          </div>
          {lastExport && (
            <div className="mt-2 p-2 rounded bg-[var(--color-bg-primary)] border border-[var(--color-border)]">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs text-[var(--color-text-secondary)]">
                  Exported {plural(lastExport.manifest.count, 'track')}
                  {lastExport.sampleFiles &&
                    ` with ${plural(Object.keys(lastExport.sampleFiles).length, 'sample file')}`}
                </span>
                <div className="flex gap-3">
                  <button
                    onClick={copyExport}
                    className="text-xs text-[var(--color-primary)] hover:underline whitespace-nowrap"
                  >
                    Copy JSON
                  </button>
                  <button
                    onClick={() => downloadExport(lastExport)}
                    className="text-xs text-[var(--color-primary)] hover:underline whitespace-nowrap"
                    data-testid="audio-export-download"
                  >
                    Download
                  </button>
                </div>
              </div>
              {lastExport.sampleFilesLeftOut > 0 && (
                <p className="text-xs text-warning" data-testid="audio-export-samples-left-out">
                  {plural(lastExport.sampleFilesLeftOut, 'sample file')} did not fit in the export
                  (it stays within the federation body size). A peer that can reach this server
                  fetches them by hash; one that cannot gets the tracks without them.
                </p>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Import */}
      <Card title="Import Tracks" icon={Download}>
        <div className="space-y-3">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 mb-1 text-xs">
              <label htmlFor="audio-import-json" className="text-[var(--color-text-secondary)]">
                Paste export JSON
              </label>
              <label className="inline-flex items-center min-h-[44px] sm:min-h-0 text-[var(--color-primary)] hover:underline cursor-pointer">
                or load an export file
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={loadImportFile}
                  className="sr-only"
                  data-testid="audio-import-file"
                />
              </label>
            </div>
            <textarea
              id="audio-import-json"
              value={importJson}
              onChange={e => setImportJson(e.target.value)}
              placeholder="Paste export data from another server..."
              rows={4}
              className="w-full px-3 py-1.5 text-sm rounded bg-[var(--color-bg-primary)] border border-[var(--color-border)] text-[var(--color-text-primary)] placeholder-[var(--color-text-tertiary)] font-mono"
            />
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm text-[var(--color-text-secondary)]">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={e => setDryRun(e.target.checked)}
                className="rounded"
              />
              Dry run
            </label>
            <button
              onClick={handleImport}
              disabled={importing || !importJson.trim()}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded border border-[var(--color-border)] text-[var(--color-text-primary)] hover:border-[var(--color-text-secondary)] disabled:opacity-50"
            >
              {importing ? <Spinner size={14} inline /> : <Download className="w-3.5 h-3.5" />}
              {dryRun ? 'Preview' : 'Import'}
            </button>
          </div>
          {lastImport && (
            <div className="mt-2 p-2 rounded bg-[var(--color-bg-primary)] border border-[var(--color-border)]">
              <p className="text-xs text-[var(--color-text-secondary)]">
                {lastImport.dryRun ? 'Preview: ' : ''}
                {lastImport.imported} imported, {lastImport.skipped} duplicates
                {lastImport.errors?.length > 0 && `, ${lastImport.errors.length} errors`}
                {lastImport.signatureErrors?.length > 0 &&
                  `, ${lastImport.signatureErrors.length} unsigned or badly signed`}
                {lastImport.samplesFilled > 0 &&
                  `, ${plural(lastImport.samplesFilled, 'missing sample file')} received`}
                {!lastImport.dryRun &&
                  lastImport.imported > 0 &&
                  '. Imported tracks wait in the library until you approve them.'}
              </p>
            </div>
          )}
        </div>
      </Card>

      {/* Peer Sync */}
      <Card title="Peer Sync" icon={Users}>
        {neo4jPeers.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">
            No peers found. Add peers from the Federation page.
          </p>
        ) : (
          <div className="space-y-2">
            {neo4jPeers.map(peer => {
              const isOnline = relayPeerIds.has(peer.serverId);
              return (
                <div
                  key={peer.serverId}
                  className="flex items-center justify-between p-2 rounded bg-[var(--color-bg-primary)] border border-[var(--color-border)]"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full flex-shrink-0 ${isOnline ? 'bg-success' : 'bg-text-tertiary'}`}
                    />
                    <span className="text-sm text-[var(--color-text-primary)] truncate">
                      {peer.serverId}
                    </span>
                    {isOnline && (
                      <span className="text-[10px] text-success flex-shrink-0">online</span>
                    )}
                  </div>
                  <button
                    onClick={() => handlePeerSync(peer.serverId)}
                    disabled={syncing === peer.serverId}
                    className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-text-secondary)] disabled:opacity-50 flex-shrink-0"
                  >
                    {syncing === peer.serverId ? (
                      <Spinner size={12} inline />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    Sync
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {stats?.syncStates && Object.keys(stats.syncStates).length > 0 && (
          <div className="mt-3 pt-3 border-t border-[var(--color-border)]">
            <p className="text-xs text-[var(--color-text-secondary)] mb-2">Sync history:</p>
            {Object.entries(stats.syncStates).map(([peerId, state]) => (
              <div key={peerId} className="text-xs text-[var(--color-text-secondary)] py-0.5">
                <span className="font-medium">{peerId}</span>
                {' — '}
                {state.tracksImported || 0} tracks imported
                {state.lastSync && `, last sync ${new Date(state.lastSync).toLocaleDateString()}`}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
