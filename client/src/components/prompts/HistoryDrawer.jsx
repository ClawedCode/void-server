import React, { useCallback, useEffect, useState } from 'react';
import { History, X, RotateCcw, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';

const REASONS = {
  create: 'Created',
  update: 'Saved',
  reset: 'Reset to default',
  revert: 'Restored',
  baseline: 'Before first save',
  'default-upgrade': 'Default updated',
};

const LINE_STYLES = {
  add: 'bg-success/10 text-success',
  del: 'bg-error/10 text-error',
  same: 'text-text-secondary',
};
const LINE_MARKS = { add: '+', del: '-', same: ' ' };

const formatDate = iso => new Date(iso).toLocaleString();

// Side drawer listing the saved versions of a template or variable. Selecting a version shows its
// diff against the current item; restoring it (after an in-page confirmation) saves a new version.
const HistoryDrawer = ({ kind, id, name, onClose, onReverted }) => {
  const base = `/api/prompts/${kind}/${encodeURIComponent(id)}/history`;
  const [versions, setVersions] = useState(null);
  const [selected, setSelected] = useState(null);
  const [diff, setDiff] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadVersions = useCallback(
    () =>
      apiJson(base)
        .then(data => setVersions(data.versions))
        .catch(err => {
          toast.error(`History: ${err.message}`);
          setVersions([]);
        }),
    [base]
  );

  useEffect(() => {
    loadVersions();
  }, [loadVersions]);

  useEffect(() => {
    setDiff(null);
    setConfirming(false);
    if (!selected) return;
    apiJson(`${base}/diff?from=${encodeURIComponent(selected.version)}&to=current`)
      .then(data => setDiff(data.diff))
      .catch(err => toast.error(`Diff: ${err.message}`));
  }, [base, selected]);

  const revert = async () => {
    setBusy(true);
    const data = await apiJson(`${base}/${encodeURIComponent(selected.version)}/revert`, {
      method: 'POST',
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    setConfirming(false);
    if (!data) return;
    toast.success(`Restored the version from ${formatDate(selected.savedAt)}`);
    setSelected(null);
    await loadVersions();
    onReverted?.();
  };

  const changed = diff?.lines.some(l => l.type !== 'same');

  return (
    <div className="fixed inset-0 z-50 flex justify-end" data-testid="prompt-history-drawer">
      <div className="absolute inset-0 bg-background/70" onClick={onClose} />
      <div className="relative w-full max-w-3xl h-full flex flex-col bg-surface-solid border-l border-border shadow-xl">
        <div className="p-4 border-b border-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History size={18} className="text-primary flex-shrink-0" />
            <h2 className="font-semibold text-text-primary truncate">History: {name || id}</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-border/50 text-text-secondary"
            data-testid="prompt-history-close"
            title="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          <div
            className="md:w-64 flex-shrink-0 overflow-y-auto border-b md:border-b-0 md:border-r border-border max-h-48 md:max-h-none"
            data-testid="prompt-history-list"
          >
            {versions === null && (
              <div className="p-4 text-text-tertiary flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" /> Loading...
              </div>
            )}
            {versions?.length === 0 && (
              <p className="p-4 text-sm text-text-tertiary">
                No saved versions yet. Each save from now on is kept here.
              </p>
            )}
            {versions?.map((v, index) => (
              <button
                key={v.version}
                onClick={() => setSelected(v)}
                data-testid={`prompt-history-item-${v.version}`}
                className={`w-full text-left px-3 py-2 border-b border-border text-sm transition-colors ${
                  selected?.version === v.version
                    ? 'bg-primary/10 text-primary'
                    : 'text-text-primary hover:bg-border/50'
                }`}
              >
                <div>{formatDate(v.savedAt)}</div>
                <div className="text-xs text-text-tertiary">
                  {REASONS[v.reason] || v.reason}
                  {index === 0 && ' · latest'}
                </div>
              </button>
            ))}
          </div>

          <div className="flex-1 min-w-0 flex flex-col">
            {!selected ? (
              <p className="p-4 text-sm text-text-tertiary">
                Select a version to compare it with the current{' '}
                {kind === 'templates' ? 'template' : 'variable'}.
              </p>
            ) : (
              <>
                <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
                  <span className="text-sm text-text-secondary flex-1">
                    {formatDate(selected.savedAt)} compared with current
                  </span>
                  {!confirming ? (
                    <button
                      className="btn btn-secondary text-sm flex items-center gap-2"
                      disabled={!changed || busy}
                      onClick={() => setConfirming(true)}
                      data-testid="prompt-history-revert-button"
                    >
                      <RotateCcw size={14} />
                      Restore this version
                    </button>
                  ) : (
                    <div
                      className="flex flex-wrap items-center gap-2 p-2 rounded border border-warning/50 bg-warning/10"
                      data-testid="prompt-history-confirm"
                    >
                      <span className="text-sm text-text-primary">
                        Restore it? The current version stays in the history.
                      </span>
                      <button
                        className="btn btn-secondary text-sm"
                        disabled={busy}
                        onClick={() => setConfirming(false)}
                        data-testid="prompt-history-cancel-revert"
                      >
                        Cancel
                      </button>
                      <button
                        className="btn btn-warning text-sm"
                        disabled={busy}
                        onClick={revert}
                        data-testid="prompt-history-confirm-revert"
                      >
                        {busy ? 'Restoring...' : 'Restore'}
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex-1 overflow-auto p-3" data-testid="prompt-history-diff">
                  {!diff && (
                    <div className="text-text-tertiary flex items-center gap-2 text-sm">
                      <Loader2 size={14} className="animate-spin" /> Loading diff...
                    </div>
                  )}
                  {diff && !changed && (
                    <p className="text-sm text-text-tertiary">Same as the current version.</p>
                  )}
                  {diff && changed && (
                    <pre className="text-xs font-mono whitespace-pre-wrap break-words">
                      {diff.lines.map((line, i) => (
                        <div key={i} className={`px-2 ${LINE_STYLES[line.type]}`}>
                          {LINE_MARKS[line.type]} {line.text}
                        </div>
                      ))}
                    </pre>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        <p className="p-3 border-t border-border text-xs text-text-tertiary">
          Lines marked - are in the selected version, lines marked + are in the current one. The
          newest 50 versions are kept.
        </p>
      </div>
    </div>
  );
};

export default HistoryDrawer;
