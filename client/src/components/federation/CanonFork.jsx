import { CopyButton } from '../ui';
import { BTN, branchLine, COPY, shortCid, stewardLine } from './canonsView';

// A version the owner is asked to follow: what it lists, who keeps it and who signed it
export const ProposedVersion = ({ version }) => (
  <div className="text-sm space-y-1 min-w-0" data-testid="canon-proposed-version">
    <p className="text-void-fg-primary">
      Version {version.seq}
      {version.name ? ` of “${version.name}”` : ''} · {version.records.length} record
      {version.records.length === 1 ? '' : 's'}
    </p>
    <p className="text-xs text-void-fg-muted">
      {stewardLine(version.threshold, version.stewards)} · signed by{' '}
      {version.signers.map(shortCid).join(', ')} · dated{' '}
      {new Date(version.createdAt).toLocaleString()} (the signer&apos;s word, never used to order
      versions)
    </p>
    <div className="flex items-center gap-1 min-w-0">
      <code className="text-xs font-mono text-void-fg-muted break-all">{version.cid}</code>
      <CopyButton text={version.cid} label="Copy version CID" className={COPY} />
    </div>
  </div>
);

// Every fork of a canon: the version it splits after and each branch, which the owner can choose to follow (or,
// for the branch followed now, keep, unless `keepable` is false: a fork the owner already settled)
export const ForkBranches = ({ forks, onFollow, busy, keepable = true }) => (
  <ul className="space-y-3" data-testid="canon-forks">
    {forks.map(fork => (
      <li key={fork.at} className="space-y-2 min-w-0">
        <p className="text-xs text-void-fg-muted">
          After version {fork.seq} ({shortCid(fork.at)}), stewards signed {fork.branches.length}{' '}
          different versions:
        </p>
        <ul className="space-y-2">
          {fork.branches.map(branch => (
            <li key={branch.cid} className="flex flex-wrap items-center gap-2 text-sm min-w-0">
              <code className="text-xs font-mono" title={branch.cid}>
                {shortCid(branch.cid)}
              </code>
              <span className="text-xs text-void-fg-muted min-w-0">{branchLine(branch)}</span>
              {branch.followed && (
                <span className="text-xs px-2 py-0.5 rounded border border-success/30 bg-success/10 text-success">
                  Followed
                </span>
              )}
              {onFollow && (keepable || !branch.followed) && (
                <button
                  type="button"
                  className={BTN}
                  disabled={busy === true || busy === branch.cid}
                  onClick={() => onFollow({ cid: branch.cid, seq: fork.seq + 1 }, branch.followed)}
                >
                  {branch.followed ? 'Keep this branch' : 'Follow this branch'}
                </button>
              )}
            </li>
          ))}
        </ul>
      </li>
    ))}
  </ul>
);
