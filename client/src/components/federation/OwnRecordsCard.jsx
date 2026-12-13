import { useState } from 'react';
import { FileText } from 'lucide-react';
import FederationCard from './FederationCard';
import { CopyButton, EmptyState } from '../ui';
import RecordHistory from '../memories/RecordHistory';
import { formatDate, shortId } from './recordsView';

const FIRST_PAGE = 50;

// The records this server has published: count, latest date and a newest-first list. A published root opens its
// history, where one no memory points at can be restored to the graph or patched.
// `status` is the body of GET /api/federation/records/status; `onChanged` runs after an action in a history.
const OwnRecordsCard = ({ own, status, onChanged }) => {
  const [showAll, setShowAll] = useState(false);
  const [historyRoot, setHistoryRoot] = useState(null);
  const records = [...own.records].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const shown = showAll ? records : records.slice(0, FIRST_PAGE);
  const latest = records[0]?.at;

  return (
    <FederationCard title="Your records" icon={FileText}>
      {records.length === 0 ? (
        <EmptyState
          compact
          title="You have not published any records yet"
          hint="Publish a memory and its signed record shows up here."
          testId="records-own-empty"
        />
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-void-fg-secondary" data-testid="records-own-summary">
            {records.length} published. Latest: {formatDate(latest)}
          </p>
          <ul className="divide-y divide-void-border" data-testid="records-own-list">
            {shown.map(record => (
              <li key={record.cid} className="flex flex-wrap items-center gap-2 py-1 min-w-0">
                <span className="text-xs px-2 py-0.5 rounded bg-void-bg-tertiary text-void-fg-secondary shrink-0">
                  {record.kind}
                </span>
                <code className="text-xs font-mono truncate min-w-0" title={record.cid}>
                  {shortId(record.cid)}
                </code>
                <CopyButton
                  text={record.cid}
                  label="Copy record CID"
                  className="shrink-0 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
                />
                {record.memoryId === null && (
                  <span
                    className="text-xs px-2 py-0.5 rounded border border-warning/30 bg-warning/10 text-warning shrink-0"
                    data-testid={`records-own-orphan-${record.cid}`}
                  >
                    No memory
                  </span>
                )}
                <span className="ml-auto text-xs text-void-fg-muted shrink-0">
                  {formatDate(record.at)}
                </span>
                {record.kind === 'publish' && (
                  <button
                    type="button"
                    onClick={() => setHistoryRoot(record.cid)}
                    className="btn btn-secondary min-h-[44px] sm:min-h-0 shrink-0"
                    data-testid={`records-own-history-${record.cid}`}
                  >
                    History
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!showAll && records.length > FIRST_PAGE && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="btn btn-secondary min-h-[44px] sm:min-h-0"
            >
              Show all {records.length}
            </button>
          )}
        </div>
      )}
      {historyRoot && (
        <RecordHistory
          root={historyRoot}
          open
          onClose={() => setHistoryRoot(null)}
          onChanged={onChanged}
          status={status}
        />
      )}
    </FederationCard>
  );
};

export default OwnRecordsCard;
