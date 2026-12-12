import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { confirm, CopyButton } from '../ui';
import { apiJson } from '../../utils/api';
import { recordState } from './recordState.js';

const PUBLISH_BODY =
  'A published record is permanent. It is signed with your wallet and stored on IPFS, and this app will never delete or change it. Later corrections are published as new records. Other nodes may keep copies.';

const badgeClass = 'text-xs px-2 py-1 rounded border bg-success/10 text-success border-success/30';
const buttonClass =
  'text-xs px-2 py-1 rounded border border-border text-text-secondary hover:bg-border/50 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';

// The published-record badge and Publish action of a memory row.
// `status` is the body of GET /api/federation/records/status.
const RecordBadge = ({ memory, status, onPublished }) => {
  const [busy, setBusy] = useState(false);
  // Set synchronously so a fast double click cannot open two dialogs or send two requests
  const inFlight = useRef(false);
  const state = recordState(memory, status);
  if (state.kind === 'none') return null;

  const publish = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const ok = await confirm({
      title: 'Publish this memory?',
      body: PUBLISH_BODY,
      confirmLabel: 'Publish',
    });
    if (!ok) {
      inFlight.current = false;
      setBusy(false);
      return;
    }
    const error = await apiJson(`/api/federation/records/publish/${memory.id}`, {
      method: 'POST',
    }).then(
      () => null,
      err => err
    );
    inFlight.current = false;
    setBusy(false);
    if (error) {
      toast.error(error.message || 'Could not publish');
      return;
    }
    toast.success('Published');
    onPublished?.();
  };

  const stop = e => e.stopPropagation();

  if (state.kind === 'published') {
    return (
      <span
        className="flex items-center gap-1"
        onClick={stop}
        data-testid={`record-badge-${memory.id}`}
      >
        <span className={badgeClass}>Published</span>
        <span className="text-xs font-mono text-text-tertiary" title={state.cid}>
          {state.cid.slice(0, 12)}…
        </span>
        <CopyButton text={state.cid} label="Copy record CID" className="touch-target" />
      </span>
    );
  }

  if (state.kind === 'legacy') {
    return (
      <span
        className="flex items-center gap-1"
        onClick={stop}
        data-testid={`record-legacy-${memory.id}`}
      >
        <span className="text-xs px-2 py-1 rounded border bg-surface text-text-secondary border-border">
          Legacy pin
        </span>
        {state.canPublish && (
          <button
            type="button"
            onClick={e => {
              stop(e);
              publish();
            }}
            disabled={busy}
            className={buttonClass}
            data-testid={`publish-memory-${memory.id}`}
          >
            Publish as record
          </button>
        )}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={e => {
        stop(e);
        publish();
      }}
      disabled={state.disabled || busy}
      title={state.disabled ? state.reason : undefined}
      className={buttonClass}
      data-testid={`publish-memory-${memory.id}`}
    >
      Publish
    </button>
  );
};

export default RecordBadge;
