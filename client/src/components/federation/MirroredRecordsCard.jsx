import { useCallback, useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import toast from 'react-hot-toast';
import FederationCard from './FederationCard';
import { confirm, CopyButton, EmptyState, ProgressBar, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { endorsementBadge, formatTokens } from './burnView.js';
import { BackRecordButton } from './BurnControl';
import {
  budgetUse,
  formatBytes,
  formatDate,
  peerRunLine,
  runNowState,
  shortId,
} from './recordsView';

const BTN = 'btn btn-secondary min-h-[44px] sm:min-h-0';
const api = (path, method = 'POST') =>
  apiJson(`/api/federation/records/${path}`, { method }).catch(err => {
    toast.error(err.message);
    return null;
  });

// What other wallets burned to back a mirrored record (ADR 0036), apart from its author's burn
const BackingChip = ({ burn, mint }) => {
  const badge = endorsementBadge(burn, mint);
  if (!badge) return null;
  return (
    <span
      className="text-xs px-2 py-0.5 rounded shrink-0 bg-void-bg-tertiary text-void-fg-secondary"
      title={badge.title}
      data-testid="records-backing"
    >
      {badge.label}
    </span>
  );
};

// One expanded author: their mirrored records with their burn and backing, Review, Back this record and Drop.
// `burns` is GET /api/federation/records/burns/settings (null hides Back this record).
const AuthorRecords = ({ author, burns, onChanged }) => {
  const [records, setRecords] = useState(null);
  const [failed, setFailed] = useState(null);
  const [reviewing, setReviewing] = useState(() => new Set());

  const load = useCallback(async () => {
    setFailed(null);
    const data = await apiJson(
      `/api/federation/records/mirrored?author=${encodeURIComponent(author)}`
    ).catch(err => {
      setFailed(err.message);
      return null;
    });
    if (data) setRecords(data.records);
  }, [author]);
  useEffect(() => {
    load();
  }, [load]);

  // One request per record at a time: its button is disabled until the answer comes
  const review = async cid => {
    if (reviewing.has(cid)) return;
    setReviewing(current => new Set(current).add(cid));
    const answer = await api(`import/${encodeURIComponent(cid)}`);
    setReviewing(current => {
      const next = new Set(current);
      next.delete(cid);
      return next;
    });
    if (answer) toast.success(answer.message || 'Record reviewed');
  };

  const drop = async cid => {
    const ok = await confirm({
      title: 'Drop this record',
      body: 'This server stops keeping this record and will not mirror it again. Its history here shows it as dropped. A record a memory here depends on (the record a memory you imported came from, or a correction or withdrawal of it by its author) is kept. You can bring a dropped record back by importing its CID in the Memory Inbox, unless its author is blocked.',
      confirmLabel: 'Drop',
      danger: true,
    });
    if (!ok) return;
    const answer = await api(`drop/${encodeURIComponent(cid)}`);
    if (!answer) return;
    toast.success('Record dropped');
    await load();
    onChanged();
  };

  if (failed) {
    return (
      <p className="text-sm text-error py-2" role="alert">
        Could not load this author's records: {failed}{' '}
        <button type="button" className="underline min-h-[44px] sm:min-h-0" onClick={load}>
          Retry
        </button>
      </p>
    );
  }
  if (!records) return <Spinner size={16} inline className="text-void-fg-muted my-2" />;
  if (records.length === 0) {
    return <p className="text-sm text-void-fg-muted py-2">No records kept for this author.</p>;
  }
  return (
    <ul className="divide-y divide-void-border" data-testid="records-author-list">
      {records.map(record => (
        <li key={record.cid} className="flex flex-wrap items-center gap-2 py-1 min-w-0">
          <span className="text-xs px-2 py-0.5 rounded bg-void-bg-tertiary text-void-fg-secondary shrink-0">
            {record.kind}
          </span>
          <code className="text-xs font-mono truncate min-w-0 flex-1" title={record.cid}>
            {shortId(record.cid)}
          </code>
          <CopyButton
            text={record.cid}
            label="Copy record CID"
            className="shrink-0 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
          />
          {record.burn?.amount > 0 && (
            <span
              className={`text-xs px-2 py-0.5 rounded shrink-0 ${record.burn.meetsMinimum ? 'bg-success/10 text-success' : 'bg-void-bg-tertiary text-void-fg-secondary'}`}
              title={
                record.burn.meetsMinimum
                  ? 'Verified burn on chain'
                  : 'Verified burn, under the minimum for this kind of record'
              }
            >
              Burned {formatTokens(record.burn.amount)}
            </span>
          )}
          <BackingChip burn={record.burn} mint={burns?.settings?.mint} />
          <span className="text-xs text-void-fg-muted shrink-0">{formatDate(record.at)}</span>
          <button
            type="button"
            className={BTN}
            disabled={reviewing.has(record.cid)}
            onClick={() => review(record.cid)}
          >
            {reviewing.has(record.cid) ? 'Reviewing...' : 'Review'}
          </button>
          <BackRecordButton
            cid={record.cid}
            author={record.author}
            burns={burns}
            onBacked={load}
            className={BTN}
          />
          <button type="button" className={BTN} onClick={() => drop(record.cid)}>
            Drop
          </button>
        </li>
      ))}
    </ul>
  );
};

// Records mirrored from peers: storage use, each peer's last run, Run now and the authors kept
const MirroredRecordsCard = ({ mirror, job, burns, refetch }) => {
  const [openAuthor, setOpenAuthor] = useState(null);
  const [starting, setStarting] = useState(false);
  const { settings, usage, peers, authors, pendingApply } = mirror;
  const budget = budgetUse(usage, settings.maxBytes);
  const runNow = runNowState({ job, starting });

  const startRun = async () => {
    setStarting(true);
    const answer = await apiJson('/api/jobs/federation-record-mirror/run', {
      method: 'POST',
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setStarting(false);
    if (answer) toast.success('Mirror run started');
    refetch();
  };

  const dropAll = async author => {
    const ok = await confirm({
      title: 'Drop all records',
      body: `Drop every record mirrored from ${shortId(author)}? This server stops keeping them and will not mirror them again. Their histories here show them as dropped. Records a memory here depends on (the record a memory you imported came from, or a correction or withdrawal of it by its author) are kept. You can bring one back by importing its CID in the Memory Inbox, unless the author is blocked.`,
      confirmLabel: 'Drop all',
      danger: true,
    });
    if (!ok) return;
    const answer = await api(`drop-author/${encodeURIComponent(author)}`);
    if (!answer) return;
    const dropped = `Dropped ${answer.count} ${answer.count === 1 ? 'record' : 'records'}`;
    toast.success(
      answer.kept > 0 ? `${dropped}; kept ${answer.kept} that a memory here depends on` : dropped
    );
    setOpenAuthor(null);
    refetch();
  };

  const block = async author => {
    const ok = await confirm({
      title: 'Block this author',
      body: `Stop mirroring records from ${shortId(author)}? Their corrections and withdrawals also stop reaching the memories you imported from them, including ones already stored here, and importing their records by CID is refused. Records already kept stay until you drop them.`,
      confirmLabel: 'Block',
      danger: true,
    });
    if (!ok) return;
    if (await api(`block/${encodeURIComponent(author)}`)) {
      toast.success('Author blocked');
      refetch();
    }
  };

  const unblock = async author => {
    if (await api(`block/${encodeURIComponent(author)}`, 'DELETE')) {
      toast.success('Author unblocked');
      refetch();
    }
  };

  return (
    <FederationCard
      title="Mirrored records"
      icon={Link2}
      actions={
        <button
          type="button"
          className={BTN}
          disabled={runNow.disabled}
          onClick={startRun}
          aria-describedby={runNow.reason ? 'records-run-now-reason' : undefined}
          data-testid="records-run-now"
        >
          {runNow.label}
        </button>
      }
    >
      <div className="space-y-4">
        {runNow.reason && (
          <p id="records-run-now-reason" className="text-sm text-void-fg-muted">
            {runNow.reason}
          </p>
        )}
        <div>
          <ProgressBar
            value={budget.fraction}
            max={1}
            label="Mirrored records storage used"
            testId="records-budget"
          />
          <p className="text-xs text-void-fg-secondary mt-1">{budget.label}</p>
          {pendingApply > 0 && (
            <p className="text-xs text-void-fg-muted mt-1" data-testid="records-pending-apply">
              {pendingApply} {pendingApply === 1 ? 'mirrored record' : 'mirrored records'} could not
              be applied yet and will be retried on the next run.
            </p>
          )}
        </div>

        {settings.mode === 'off' ? (
          <p className="text-sm text-void-fg-muted">Mirroring is off.</p>
        ) : (
          <ul className="space-y-1" data-testid="records-peers">
            {peers.length === 0 && (
              <li className="text-sm text-void-fg-muted">No peers match the current setting.</li>
            )}
            {peers.map(peer => (
              <li key={peer.serverId} className="text-sm min-w-0">
                <span className="font-medium text-void-fg-primary break-all">
                  {peer.name || shortId(peer.serverId, 16, 6)}
                </span>
                <span className="text-void-fg-muted"> {peerRunLine(peer)}</span>
              </li>
            ))}
          </ul>
        )}

        {authors.length === 0 ? (
          <EmptyState
            compact
            title="No mirrored records yet"
            hint="Records from your peers appear here after the mirror runs."
            testId="records-mirrored-empty"
          />
        ) : (
          <ul className="divide-y divide-void-border" data-testid="records-authors">
            {authors.map(entry => (
              <li key={entry.author} className="py-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="text-xs font-mono truncate min-w-0 flex-1" title={entry.author}>
                    {shortId(entry.author, 12, 6)}
                  </code>
                  <span className="text-xs text-void-fg-secondary shrink-0">
                    {entry.count} {entry.count === 1 ? 'record' : 'records'},{' '}
                    {formatBytes(entry.bytes)}
                    {entry.burned > 0 && `, burned ${formatTokens(entry.burned)}`}
                  </span>
                  {entry.blocked && (
                    <span className="text-xs px-2 py-0.5 rounded bg-void-bg-tertiary text-error shrink-0">
                      Blocked
                    </span>
                  )}
                  <button
                    type="button"
                    className={BTN}
                    aria-expanded={openAuthor === entry.author}
                    onClick={() => setOpenAuthor(openAuthor === entry.author ? null : entry.author)}
                  >
                    {openAuthor === entry.author ? 'Hide' : 'View'}
                  </button>
                  <button type="button" className={BTN} onClick={() => dropAll(entry.author)}>
                    Drop all
                  </button>
                  {entry.blocked ? (
                    <button type="button" className={BTN} onClick={() => unblock(entry.author)}>
                      Unblock
                    </button>
                  ) : (
                    <button type="button" className={BTN} onClick={() => block(entry.author)}>
                      Block
                    </button>
                  )}
                </div>
                {openAuthor === entry.author && (
                  <div className="mt-2 pl-2 border-l border-void-border">
                    <AuthorRecords author={entry.author} burns={burns} onChanged={refetch} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </FederationCard>
  );
};

export default MirroredRecordsCard;
