import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pin } from 'lucide-react';
import toast from 'react-hot-toast';
import { CopyButton, ToggleSwitch } from '../ui';
import { apiJson } from '../../utils/api';
import RemotePinControl from '../federation/RemotePinControl';
import { pinataNotice } from '../federation/remotePinsView.js';
import { shortId } from '../federation/recordsView';
import { ownStatementLine, statementPinNotice } from '../../lib/pluginDirectory.js';

const STATEMENT_REMOTE_PINS = '/api/plugins/directory/remote-pins';
const TAG = 'text-xs px-2 py-0.5 rounded border shrink-0';

// The owner's own signed statements (listings, reviews, retractions), newest first, with where each is pinned: on
// this IPFS node under its own CID, and on Pinata by that CID on the owner's Pin on Pinata, or automatically once the
// owner turns that on here (off by default; ADR 0033). Retracted and replaced
// statements stay listed and pinned: nothing signed is deleted. `data` is GET /api/plugins/directory; `onChanged`
// reloads it.
const OwnStatementsCard = ({ data, onChanged }) => {
  const [pinning, setPinning] = useState(false);
  const [savingAuto, setSavingAuto] = useState(false);
  const own = data.own || [];
  if (own.length === 0) return null;
  const pins = data.pins || {};
  const notice = statementPinNotice(pins, own);
  const pinata = pinataNotice(pins.remote);

  const pinNow = async () => {
    setPinning(true);
    const result = await apiJson('/api/plugins/directory/pins', { method: 'POST' }).catch(err => ({
      error: err.message,
    }));
    setPinning(false);
    if (result.error) toast.error(result.error);
    else if (result.failed) toast.error(`Not pinned: ${result.failed.error}`);
    else toast.success(`Pinned ${result.pinned} statement(s) on IPFS`);
    onChanged();
  };

  const setAutoRemote = async autoRemote => {
    setSavingAuto(true);
    const result = await apiJson('/api/plugins/directory/pins/settings', {
      method: 'PUT',
      body: { autoRemote },
    }).catch(err => ({ error: err.message }));
    setSavingAuto(false);
    if (result.error) toast.error(result.error);
    else
      toast.success(
        autoRemote
          ? 'Your statements are pinned on Pinata automatically'
          : 'Your statements go to Pinata only when you ask'
      );
    onChanged();
  };

  return (
    <div className="card space-y-3" data-testid="own-statements">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-text-primary flex items-center gap-2">
          <Pin className="w-4 h-4" />
          Your statements ({own.length})
        </h3>
        {notice?.kind === 'waiting' && (
          <button
            onClick={pinNow}
            disabled={pinning}
            className="btn btn-secondary touch-target disabled:opacity-50"
            data-testid="own-statements-pin-now"
          >
            {pinning ? 'Pinning…' : 'Pin now'}
          </button>
        )}
      </div>
      <p className="text-xs text-text-tertiary">
        Your statements are pinned on your IPFS node under their own CID, so anyone can fetch them
        by CID, not only your peers. Retracted and replaced ones stay pinned: nothing signed is
        deleted.
        {pins.remote?.configured &&
          ' Pin on Pinata pins one there by the same CID; Pinata fetches it from your node, so keep the node reachable until the pin lands.'}
      </p>
      {pins.remote?.configured && (
        <ToggleSwitch
          enabled={Boolean(pins.autoRemote)}
          onChange={setAutoRemote}
          disabled={savingAuto}
          label="Pin my statements on Pinata automatically"
          testId="own-statements-auto-remote"
        />
      )}
      {notice && (
        <p className="text-sm text-warning" role="status" data-testid="own-statements-notice">
          {notice.text}
        </p>
      )}
      {pinata?.kind === 'unsupported' && (
        <p className="text-sm text-warning" role="status">
          {pinata.text}
        </p>
      )}
      {pinata?.kind === 'setup' && (
        <p className="text-xs text-text-tertiary">
          To pin them on Pinata as well, turn Pinata on and add a JWT on the{' '}
          <Link to="/ipfs" className="underline">
            IPFS page
          </Link>
          .
        </p>
      )}
      <ul className="divide-y divide-border">
        {own.map(statement => (
          <li key={statement.cid} className="py-2 space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-sm text-text-primary">{ownStatementLine(statement)}</span>
              <code className="text-xs font-mono truncate min-w-0" title={statement.cid}>
                {shortId(statement.cid)}
              </code>
              <CopyButton
                text={statement.cid}
                label="Copy statement CID"
                className="shrink-0 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
              />
              {pins.ipfs &&
                (statement.pinned ? (
                  <span className={`${TAG} bg-success/10 text-success border-success/30`}>
                    On IPFS
                  </span>
                ) : (
                  <span className={`${TAG} bg-warning/10 text-warning border-warning/30`}>
                    Not pinned yet
                  </span>
                ))}
              <span className="ml-auto text-xs text-text-tertiary shrink-0">
                {new Date(statement.createdAt).toLocaleDateString()}
              </span>
            </div>
            {statement.pinned && (
              <RemotePinControl
                cid={statement.cid}
                status={pins.remote}
                onChanged={onChanged}
                base={STATEMENT_REMOTE_PINS}
                noun="statement"
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};

export default OwnStatementsCard;
