import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Cloud } from 'lucide-react';
import FederationCard from './FederationCard';
import RemotePinControl from './RemotePinControl';
import { requestRemotePin } from './remotePinsApi.js';
import { CopyButton, EmptyState, LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { shortId } from './recordsView';
import {
  REMOTE_PIN_POLL_MS,
  anyActive,
  jobDetail,
  pinataNotice,
  typedCid,
} from './remotePinsView.js';

const inputClass =
  'basis-full sm:basis-auto sm:flex-1 min-w-0 min-h-[44px] text-sm rounded border border-void-border bg-void-bg-primary text-void-fg-primary p-2 font-mono focus:outline-none focus:ring-1 focus:ring-primary';

// Remote pins of held records on Pinata, by CID: whether Pinata is set up and its plan can pin by CID, a field to pin
// any held record (a withdrawal or a note too), and every job with its state. Reads the jobs again while one is
// active; the server asks Pinata on its own schedule.
const RemotePinsCard = () => {
  const [active, setActive] = useState(false);
  const [cid, setCid] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async signal => {
    const status = await apiJson('/api/federation/records/remote-pins', { signal });
    setActive(anyActive(status.jobs));
    return status;
  }, []);
  const { data, error, loading, refetch } = useVisibleRefetch(load, {
    intervalMs: active ? REMOTE_PIN_POLL_MS : null,
  });

  const pinTyped = async () => {
    const typed = typedCid(cid);
    if (!typed) return;
    setBusy(true);
    const job = await requestRemotePin(typed);
    setBusy(false);
    if (job) setCid('');
    refetch();
  };

  const body = () => {
    if (!data) {
      if (error && !loading) {
        return (
          <LoadError title="Could not load remote pins" error={error} onRetry={refetch} compact />
        );
      }
      return <Spinner size={16} inline className="text-void-fg-muted" />;
    }
    const notice = pinataNotice(data);
    return (
      <div className="space-y-3">
        <p className="text-sm text-void-fg-secondary">
          Pinata pins a record under its own CID, so anyone can fetch it while this server is
          offline. Pinata fetches the record from the IPFS network itself: this node, or a peer that
          mirrors the record, must stay reachable until the pin lands (Pinata searches for up to a
          day).
        </p>
        {notice?.kind === 'setup' && (
          <p className="text-sm text-void-fg-muted" data-testid="remote-pins-setup">
            {notice.text}{' '}
            <Link to="/ipfs" className="underline">
              Open the IPFS page
            </Link>
          </p>
        )}
        {notice?.kind === 'unsupported' && (
          <p
            className="text-sm rounded border border-warning/30 bg-warning/10 text-warning p-2"
            role="status"
            data-testid="remote-pins-unsupported"
          >
            {notice.text}
          </p>
        )}
        {data.configured && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={e => {
              e.preventDefault();
              pinTyped();
            }}
          >
            <label htmlFor="remote-pin-cid" className="sr-only">
              Record CID
            </label>
            <input
              id="remote-pin-cid"
              value={cid}
              onChange={e => setCid(e.target.value)}
              placeholder="CID of a record this server holds"
              className={inputClass}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="submit"
              disabled={busy || !typedCid(cid)}
              className="btn btn-secondary min-h-[44px] shrink-0"
              data-testid="remote-pin-submit"
            >
              {busy ? 'Asking Pinata…' : 'Pin on Pinata'}
            </button>
          </form>
        )}
        {data.jobs.length === 0 ? (
          <EmptyState
            compact
            title="No remote pins yet"
            hint="Pin a record from its history, or by its CID above."
            testId="remote-pins-empty"
          />
        ) : (
          <ul className="divide-y divide-void-border" data-testid="remote-pins-list">
            {data.jobs.map(job => (
              <li key={job.cid} className="py-2 space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="text-xs px-2 py-0.5 rounded bg-void-bg-tertiary text-void-fg-secondary shrink-0">
                    {job.kind} · {job.source}
                  </span>
                  <code className="text-xs font-mono truncate min-w-0" title={job.cid}>
                    {shortId(job.cid)}
                  </code>
                  <CopyButton
                    text={job.cid}
                    label="Copy record CID"
                    className="shrink-0 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
                  />
                </div>
                <RemotePinControl cid={job.cid} status={data} onChanged={refetch} />
                <p className="text-xs text-void-fg-muted">{jobDetail(job)}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  return (
    <FederationCard title="Remote pins" icon={Cloud}>
      {body()}
    </FederationCard>
  );
};

export default RemotePinsCard;
