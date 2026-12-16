import { useState } from 'react';
import { RECORD_REMOTE_PINS, checkRemotePin, requestRemotePin } from './remotePinsApi.js';
import {
  checkAction,
  isActive,
  jobFor,
  needsReachableNode,
  pinAction,
  stateTag,
} from './remotePinsView.js';

const BTN =
  'text-xs px-2 py-1 rounded border border-border text-text-secondary hover:bg-border/50 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';

// The remote pin of one held record: its state, why it failed, the node reachability note while it is active, and
// Pin on Pinata, Try again, Check now or Check again. `status` is GET /api/federation/records/remote-pins (null hides it all);
// `onChanged` runs after an action. `base` and `noun` point it at another kind of remote pin (the owner's plugin
// statements: /api/plugins/directory/remote-pins, 'statement').
const RemotePinControl = ({
  cid,
  status,
  onChanged,
  base = RECORD_REMOTE_PINS,
  noun = 'record',
}) => {
  const [busy, setBusy] = useState(false);
  const job = jobFor(status, cid);
  const action = pinAction(status, job);
  const check = checkAction(status, job);
  if (!status?.configured && !job) return null;

  const run = async request => {
    setBusy(true);
    await request();
    setBusy(false);
    onChanged?.();
  };
  const pin = () => run(() => requestRemotePin(cid, base, noun));
  const checkNow = () => run(() => checkRemotePin(cid, base));
  const tag = job ? stateTag(job.state) : null;

  return (
    <div className="space-y-1 min-w-0" data-testid={`remote-pin-${cid}`}>
      <div className="flex flex-wrap items-center gap-2">
        {tag && <span className={tag.className}>{tag.label}</span>}
        {action && (
          <button
            type="button"
            onClick={pin}
            disabled={busy}
            className={BTN}
            data-testid={`remote-pin-action-${cid}`}
          >
            {busy ? 'Asking Pinata…' : action.label}
          </button>
        )}
        {check && (
          <button type="button" onClick={checkNow} disabled={busy} className={BTN}>
            {busy ? 'Checking…' : check.label}
          </button>
        )}
      </div>
      {job?.state === 'failed' && job.error && <p className="text-xs text-error">{job.error}</p>}
      {job?.lastCheckError && isActive(job) && (
        <p className="text-xs text-text-tertiary">Last check failed: {job.lastCheckError}</p>
      )}
      {needsReachableNode(job) && job.reachability?.message && (
        <p className="text-xs text-warning">{job.reachability.message}</p>
      )}
    </div>
  );
};

export default RemotePinControl;
