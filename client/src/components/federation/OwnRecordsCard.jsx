import { useState } from 'react';
import { FileText } from 'lucide-react';
import FederationCard from './FederationCard';
import { CopyButton, EmptyState } from '../ui';
import { formatDate, shortId } from './recordsView';

const FIRST_PAGE = 50;

// The records this server has published: count, latest date and a newest-first list
const OwnRecordsCard = ({ own }) => {
  const [showAll, setShowAll] = useState(false);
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
              <li key={record.cid} className="flex items-center gap-2 py-1 min-w-0">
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
                <span className="ml-auto text-xs text-void-fg-muted shrink-0">
                  {formatDate(record.at)}
                </span>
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
    </FederationCard>
  );
};

export default OwnRecordsCard;
