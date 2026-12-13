import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { confirm, CopyButton } from '../ui';
import { apiJson } from '../../utils/api';
import { formatDate } from '../../utils/format';
import RecordHistory from './RecordHistory';
import { recordState, shortAuthor } from './recordState.js';

const PUBLISH_BODY =
  'A published record is permanent. It is signed with your wallet and stored on IPFS, and this app will never delete or change it. Later corrections are published as new records. Other nodes may keep copies.';

const badgeClass = 'text-xs px-2 py-1 rounded border bg-success/10 text-success border-success/30';
const PATCH_BODY =
  'This publishes the memory as it is now as a new permanent record that replaces the previous version. The previous version stays in the history.';

const REPUBLISH_BODY =
  'This publishes the memory as it is now as a new permanent record with its own history. The withdrawn record stays withdrawn and keeps its history. The new record is signed with your wallet and stored on IPFS, and other nodes may keep copies.';

const KEEP_BODY =
  'The author withdrew this record. Keeping this memory puts it back into recall on this server only; the record stays withdrawn for everyone else.';

const buttonClass =
  'text-xs px-2 py-1 rounded border border-border text-text-secondary hover:bg-border/50 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';

// The published-record badge and Publish action of a memory row.
// `status` is the body of GET /api/federation/records/status; `className` is added to the root element.
const RecordBadge = ({ memory, status, onPublished, className = '' }) => {
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Set synchronously so a fast double click cannot open two dialogs or send two requests
  const inFlight = useRef(false);
  const state = recordState(memory, status);
  if (state.kind === 'none') return null;

  // Ask, then post; one request at a time per row. `success` is the toast text, or a function of the answer
  const run = async ({ dialog, path, success, failure }) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const ok = await confirm(dialog);
    if (!ok) {
      inFlight.current = false;
      setBusy(false);
      return;
    }
    const { body, error } = await apiJson(`/api/federation/records/${path}/${memory.id}`, {
      method: 'POST',
    }).then(
      answer => ({ body: answer }),
      err => ({ error: err })
    );
    inFlight.current = false;
    setBusy(false);
    if (error) {
      toast.error(error.message || failure);
      return;
    }
    toast.success(typeof success === 'function' ? success(body) : success);
    onPublished?.();
  };

  const publish = () =>
    run({
      dialog: { title: 'Publish this memory?', body: PUBLISH_BODY, confirmLabel: 'Publish' },
      path: 'publish',
      success: 'Published',
      failure: 'Could not publish',
    });
  const patch = () =>
    run({
      dialog: { title: 'Publish a patch?', body: PATCH_BODY, confirmLabel: 'Publish patch' },
      path: 'patch',
      // A patch that only caught the memory's pointers up answers reused
      success: answer => (answer?.reused ? 'Record is already up to date' : 'Patch published'),
      failure: 'Could not publish the patch',
    });

  const republish = () =>
    run({
      dialog: {
        title: 'Publish this memory again?',
        body: REPUBLISH_BODY,
        confirmLabel: 'Publish again',
      },
      path: 'republish',
      success: 'Published as a new record',
      failure: 'Could not publish',
    });

  const keep = () =>
    run({
      dialog: { title: 'Keep this memory?', body: KEEP_BODY, confirmLabel: 'Keep anyway' },
      path: 'keep',
      success: 'Memory kept',
      failure: 'Could not keep the memory',
    });

  const stop = e => e.stopPropagation();

  const historyButton = (
    <button
      type="button"
      onClick={() => setHistoryOpen(true)}
      className={buttonClass}
      data-testid={`record-history-${memory.id}`}
    >
      History
    </button>
  );
  const history = (
    <RecordHistory
      root={memory.record?.root}
      open={historyOpen}
      onClose={() => setHistoryOpen(false)}
      onChanged={onPublished}
      status={status}
    />
  );

  if (state.kind === 'imported') {
    return (
      <span
        className={`flex flex-wrap items-center gap-1 ${className}`}
        onClick={stop}
        data-testid={`record-imported-${memory.id}`}
      >
        <span className="text-xs px-2 py-1 rounded border bg-info/10 text-info border-info/30">
          From a record by {shortAuthor(state.author)}
        </span>
        {historyButton}
        {history}
      </span>
    );
  }

  if (state.kind === 'imported-withdrawn') {
    return (
      <span
        className={`flex flex-wrap items-center gap-1 ${className}`}
        onClick={stop}
        data-testid={`record-imported-withdrawn-${memory.id}`}
      >
        <span className="text-xs px-2 py-1 rounded border bg-warning/10 text-warning border-warning/30">
          {state.kept ? 'Withdrawn by its author · kept' : 'Withdrawn by its author'}
        </span>
        {!state.kept && (
          <button
            type="button"
            onClick={keep}
            disabled={busy}
            className={buttonClass}
            data-testid={`keep-memory-${memory.id}`}
          >
            Keep anyway
          </button>
        )}
        {historyButton}
        {history}
      </span>
    );
  }

  if (state.kind === 'withdrawn') {
    return (
      <span
        className={`flex flex-wrap items-center gap-1 ${className}`}
        onClick={stop}
        data-testid={`record-withdrawn-${memory.id}`}
      >
        <span className="text-xs px-2 py-1 rounded border bg-warning/10 text-warning border-warning/30">
          Withdrawn
        </span>
        <span className="text-xs text-text-secondary">
          {formatDate(state.at, { style: 'short' })}
        </span>
        {state.canRepublish && (
          <button
            type="button"
            onClick={republish}
            disabled={busy}
            className={buttonClass}
            data-testid={`republish-memory-${memory.id}`}
          >
            Publish again
          </button>
        )}
        {historyButton}
        {history}
      </span>
    );
  }

  if (state.kind === 'published') {
    return (
      <span
        className={`flex flex-wrap items-center gap-1 ${className}`}
        onClick={stop}
        data-testid={`record-badge-${memory.id}`}
      >
        {state.shared ? (
          <span
            className={
              state.edited
                ? 'text-xs px-2 py-1 rounded border bg-warning/10 text-warning border-warning/30'
                : badgeClass
            }
          >
            {state.edited ? 'Edited since publishing' : 'Published'}
          </span>
        ) : (
          <span className="text-xs text-text-secondary">
            No longer shared; its record remains public
          </span>
        )}
        <span className="text-xs font-mono text-text-tertiary" title={state.cid}>
          {state.cid.slice(0, 12)}…
        </span>
        <CopyButton text={state.cid} label="Copy record CID" className="touch-target" />
        {state.canPatch && (
          <button
            type="button"
            onClick={patch}
            disabled={busy}
            className={buttonClass}
            data-testid={`patch-memory-${memory.id}`}
          >
            Publish patch
          </button>
        )}
        {historyButton}
        {history}
      </span>
    );
  }

  if (state.kind === 'legacy') {
    return (
      <span
        className={`flex flex-wrap items-center gap-1 ${className}`}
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

  // In a span like the other states, so the row's layout classes never land on the bordered button
  return (
    <span className={`flex items-center ${className}`} onClick={stop}>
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
    </span>
  );
};

export default RecordBadge;
