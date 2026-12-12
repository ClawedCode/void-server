import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { History, X, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { confirm, DiffViewer, EmptyState, Spinner } from '../ui';
import { useOverlay } from '../ui/useOverlay';
import { formatDate } from '../../utils/format';

const REASONS = {
  create: 'Created',
  update: 'Saved',
  reset: 'Reset to default',
  revert: 'Restored',
  baseline: 'Before first save',
  'default-upgrade': 'Default updated',
};

// Side drawer listing the saved versions of a template or variable. Selecting a version shows its
// diff against the current item; restoring it (after a confirmation dialog) saves a new version.
// A modal dialog: focus trap, Escape to close and focus restore come from the kit's useOverlay.
const HistoryDrawer = ({ kind, id, name, onClose, onReverted }) => {
  const panelRef = useRef(null);
  const titleId = useId();
  useOverlay(true, { containerRef: panelRef, onClose });
  const base = `/api/prompts/${kind}/${encodeURIComponent(id)}/history`;
  const [versions, setVersions] = useState(null);
  const [selected, setSelected] = useState(null);
  const [diff, setDiff] = useState(null);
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
    if (!selected) return;
    apiJson(`${base}/diff?from=${encodeURIComponent(selected.version)}&to=current`)
      .then(data => setDiff(data.diff))
      .catch(err => toast.error(`Diff: ${err.message}`));
  }, [base, selected]);

  const revert = async () => {
    const ok = await confirm({
      title: 'Restore this version?',
      body: `The version from ${formatDate(selected.savedAt)} becomes current. The current version stays in the history.`,
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    setBusy(true);
    const data = await apiJson(`${base}/${encodeURIComponent(selected.version)}/revert`, {
      method: 'POST',
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!data) return;
    toast.success(`Restored the version from ${formatDate(selected.savedAt)}`);
    setSelected(null);
    await loadVersions();
    onReverted?.();
  };

  const changed = diff?.lines.some(l => l.type !== 'same');

  return (
    <div className="fixed inset-0 z-50 flex justify-end" data-testid="prompt-history-drawer">
      <div className="absolute inset-0 bg-background/70" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative w-full max-w-3xl h-full flex flex-col bg-surface-solid border-l border-border shadow-xl outline-none"
      >
        <div className="p-4 border-b border-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History size={18} className="text-primary flex-shrink-0" />
            <h2 id={titleId} className="font-semibold text-text-primary truncate">
              History: {name || id}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-border/50 text-text-secondary"
            data-testid="prompt-history-close"
            title="Close"
            aria-label="Close"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          <div
            className="md:w-64 flex-shrink-0 overflow-y-auto border-b md:border-b-0 md:border-r border-border max-h-48 md:max-h-none"
            data-testid="prompt-history-list"
          >
            {versions === null && (
              <div className="p-4">
                <Spinner size="sm" showLabel label="Loading..." />
              </div>
            )}
            {versions?.length === 0 && (
              <EmptyState
                compact
                icon={History}
                title="No saved versions yet"
                hint="Each save from now on is kept here."
                testId="prompt-history-empty"
              />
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
                  <button
                    className="btn btn-secondary text-sm flex items-center gap-2"
                    disabled={!changed || busy}
                    onClick={revert}
                    data-testid="prompt-history-revert-button"
                  >
                    <RotateCcw size={14} />
                    {busy ? 'Restoring...' : 'Restore this version'}
                  </button>
                </div>
                <div className="flex-1 overflow-auto p-3" data-testid="prompt-history-diff">
                  {!diff && <Spinner size="sm" showLabel label="Loading diff..." />}
                  {diff && !changed && (
                    <p className="text-sm text-text-tertiary">Same as the current version.</p>
                  )}
                  {diff && changed && (
                    <DiffViewer lines={diff.lines} label="Selected version compared with current" />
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
