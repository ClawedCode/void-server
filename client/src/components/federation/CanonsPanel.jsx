import { useCallback, useState } from 'react';
import { BookMarked, Plus, Rss } from 'lucide-react';
import toast from 'react-hot-toast';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import FederationCard from './FederationCard';
import CanonDetail from './CanonDetail';
import { ForkBranches, ProposedVersion } from './CanonFork';
import { CopyButton, CustomSelect, EmptyState, LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import {
  BTN,
  COPY,
  FIELD,
  isCid,
  MODE_OPTIONS,
  parseCidList,
  PRIMARY,
  SELECT,
  shortCid,
  stewardLine,
  subscriptionLine,
} from './canonsView';

// Subscribe by any CID of a canon's documents: the canon it belongs to is fetched with its history, then the owner
// confirms the version to follow (the checkpoint), unless an earlier subscription left one
const SubscribeCard = ({ onDone }) => {
  const [cid, setCid] = useState('');
  const [mode, setMode] = useState('review');
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState(null);
  const valid = isCid(cid.trim());

  const send = async head => {
    setBusy(true);
    const answer = await apiJson(`/api/federation/canons/subscribe/${cid.trim()}`, {
      method: 'POST',
      body: head ? { mode, head } : { mode },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!answer) return;
    if (answer.confirm) {
      setProposal(answer);
      return;
    }
    const tried = answer.sync?.imported?.length ?? 0;
    toast.success(
      answer.sync?.error
        ? `Subscribed. The first sync did not finish: ${answer.sync.error}`
        : `Subscribed at version ${shortCid(answer.checkpoint)}: ${tried} record${tried === 1 ? '' : 's'} brought in`
    );
    setCid('');
    setProposal(null);
    onDone();
  };

  const submit = e => {
    e.preventDefault();
    if (valid && !busy) send(null);
  };

  return (
    <FederationCard title="Subscribe to a canon" icon={Rss}>
      <form onSubmit={submit} className="space-y-3" data-testid="canons-subscribe-form">
        <p className="text-sm text-void-fg-secondary">
          A canon is a list of published records kept by its stewards and signed by them. Its
          records come in through your memory inbox under their own scope, chat recalls them beside
          your own, and your own memories win where they say the same. Unsubscribing takes them out
          of recall and deletes nothing.
        </p>
        <label className="block text-xs text-void-fg-secondary">
          Canon CID (or any CID of one of its documents)
          <input
            className={FIELD}
            value={cid}
            onChange={e => {
              setCid(e.target.value);
              setProposal(null);
            }}
            placeholder="bafkrei..."
            spellCheck={false}
            autoComplete="off"
            data-testid="canons-subscribe-cid"
          />
        </label>
        <div className="block text-xs text-void-fg-secondary">
          New records
          <CustomSelect
            className={SELECT}
            options={MODE_OPTIONS}
            value={mode}
            onChange={setMode}
            label="New records"
          />
        </div>
        {cid.trim() && !valid && (
          <p className="text-sm text-error" role="alert">
            A canon CID starts with bafkrei and is 59 characters long.
          </p>
        )}
        {proposal ? (
          <div
            className="space-y-3 rounded border border-void-border p-3"
            data-testid="canons-subscribe-confirm"
          >
            <p className="text-sm text-void-fg-secondary">
              {proposal.forked
                ? 'Its stewards signed conflicting versions after this one. Choose the branch you follow: it becomes your checkpoint, and the canon goes on along it.'
                : 'Follow this version? It becomes your checkpoint: from here on the canon only moves to versions its stewards sign after it, and a conflicting branch is shown to you instead of being followed.'}
            </p>
            <ProposedVersion version={proposal.proposed} />
            {proposal.forked && (
              <div className="space-y-2" role="alert">
                <p className="text-sm text-warning">
                  This canon has forked: some steward key signed versions that conflict. Nothing
                  after the fork is fetched until you choose; check with its stewards which branch
                  is theirs.
                </p>
                <ForkBranches
                  forks={proposal.forks}
                  onFollow={branch => send(branch.cid)}
                  busy={busy ? true : null}
                />
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {!proposal.forked && (
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={busy}
                  onClick={() => send(proposal.proposed.cid)}
                >
                  {busy
                    ? 'Subscribing...'
                    : `Follow version ${proposal.proposed.seq} and subscribe`}
                </button>
              )}
              <button type="button" className={BTN} onClick={() => setProposal(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="submit" className={PRIMARY} disabled={!valid || busy}>
            {busy ? 'Fetching the canon...' : 'Subscribe'}
          </button>
        )}
      </form>
    </FederationCard>
  );
};

// Start a canon of your own: you are its first steward
const CreateCard = ({ availability, onCreated }) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [recordsText, setRecordsText] = useState('');
  const [busy, setBusy] = useState(false);
  const { cids, invalid } = parseCidList(recordsText);
  const problem = !name.trim()
    ? 'Give the canon a name.'
    : invalid.length
      ? `Not a record CID: ${invalid[0]}`
      : null;

  const submit = async e => {
    e.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    const answer = await apiJson('/api/federation/canons', {
      method: 'POST',
      body: { name: name.trim(), description: description.trim() || null, records: cids },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!answer) return;
    toast.success('Canon signed. Share its CID so others can subscribe.');
    setName('');
    setDescription('');
    setRecordsText('');
    setOpen(false);
    onCreated(answer.canon);
  };

  return (
    <FederationCard
      title="Start a canon"
      icon={Plus}
      actions={
        <button
          type="button"
          className={BTN}
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          disabled={!availability.available}
        >
          {open ? 'Close' : 'New canon'}
        </button>
      }
    >
      {!availability.available ? (
        <p className="text-sm text-void-fg-muted" data-testid="canons-unavailable">
          {availability.reason} You can still subscribe to other people&apos;s canons.
        </p>
      ) : !open ? (
        <p className="text-sm text-void-fg-muted">
          You start as its only steward and can add stewards later; changes then need the number of
          signatures you set.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-3" data-testid="canons-create-form">
          <label className="block text-xs text-void-fg-secondary">
            Name
            <input
              className={FIELD}
              value={name}
              maxLength={80}
              onChange={e => setName(e.target.value)}
            />
          </label>
          <label className="block text-xs text-void-fg-secondary">
            Description (optional)
            <textarea
              className={`${FIELD} min-h-[4rem]`}
              value={description}
              maxLength={2000}
              onChange={e => setDescription(e.target.value)}
            />
          </label>
          <label className="block text-xs text-void-fg-secondary">
            Record CIDs, one per line (optional)
            <textarea
              className={`${FIELD} font-mono min-h-[5rem]`}
              value={recordsText}
              spellCheck={false}
              onChange={e => setRecordsText(e.target.value)}
              placeholder="bafkrei..."
            />
          </label>
          {problem && name && <p className="text-sm text-error">{problem}</p>}
          <button type="submit" className={PRIMARY} disabled={Boolean(problem) || busy}>
            {busy
              ? 'Signing...'
              : `Sign canon (${cids.length} record${cids.length === 1 ? '' : 's'})`}
          </button>
        </form>
      )}
    </FederationCard>
  );
};

const CanonRow = ({ canon, open, onToggle, onChanged }) => (
  <li className="py-2 min-w-0" data-testid={`canon-row-${canon.canon}`}>
    <div className="flex flex-wrap items-center gap-2 min-w-0">
      <button
        type="button"
        className="text-left min-h-[44px] sm:min-h-0 min-w-0 basis-full sm:basis-0 flex-1"
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className="block text-sm font-medium text-void-fg-primary truncate">
          {canon.name || 'Unnamed canon'}
          {canon.seq ? (
            <span className="text-void-fg-muted font-normal"> · version {canon.seq}</span>
          ) : null}
        </span>
        <span className="block text-xs text-void-fg-muted">
          {canon.records} record{canon.records === 1 ? '' : 's'} ·{' '}
          {stewardLine(canon.threshold, canon.stewards)} · {subscriptionLine(canon.subscription)}
        </span>
      </button>
      {canon.steward && (
        <span className="text-xs px-2 py-0.5 rounded bg-void-bg-tertiary text-void-fg-secondary shrink-0">
          Steward
        </span>
      )}
      {canon.pending > 0 && (
        <span className="text-xs px-2 py-0.5 rounded border border-warning/30 bg-warning/10 text-warning shrink-0">
          {canon.pending} waiting for signatures
        </span>
      )}
      {canon.forks > 0 && (
        <span className="text-xs px-2 py-0.5 rounded border border-error/30 bg-error/10 text-error shrink-0">
          Forked
        </span>
      )}
      {!canon.followed && canon.proposedHead && (
        <span className="text-xs px-2 py-0.5 rounded border border-warning/30 bg-warning/10 text-warning shrink-0">
          Version not chosen
        </span>
      )}
      <code className="text-xs font-mono text-void-fg-muted shrink-0" title={canon.canon}>
        {shortCid(canon.canon)}
      </code>
      <CopyButton text={canon.canon} label="Copy canon CID" className={COPY} />
    </div>
    {open && <CanonDetail canon={canon.canon} onChanged={onChanged} />}
  </li>
);

// The Canons tab: subscribe, start a canon, and every canon held here with its detail on demand
const CanonsPanel = () => {
  const [openCanon, setOpenCanon] = useState(null);
  const load = useCallback(signal => apiJson('/api/federation/canons', { signal }), []);
  const { data, error, loading, refetch } = useVisibleRefetch(load);

  if (!data) {
    if (error && !loading) {
      return <LoadError title="Could not load canons" error={error} onRetry={refetch} />;
    }
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} inline className="text-void-fg-muted" />
      </div>
    );
  }

  const active = data.canons.filter(c => c.subscription?.active).length;
  return (
    <div className="space-y-4" data-testid="canons-panel">
      {error && !loading && (
        <p className="text-sm text-error" role="alert">
          Refresh failed: {error.message}
        </p>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SubscribeCard onDone={refetch} />
        <CreateCard
          availability={data}
          onCreated={canon => {
            setOpenCanon(canon);
            refetch();
          }}
        />
      </div>
      <FederationCard
        title={`Canons (${active} of ${data.maxActive} subscribed)`}
        icon={BookMarked}
      >
        {data.canons.length === 0 ? (
          <EmptyState
            compact
            title="No canons yet"
            hint="Subscribe to a canon by its CID, or start your own."
            testId="canons-empty"
          />
        ) : (
          <ul className="divide-y divide-void-border" data-testid="canons-list">
            {data.canons.map(canon => (
              <CanonRow
                key={canon.canon}
                canon={canon}
                open={openCanon === canon.canon}
                onToggle={() => setOpenCanon(c => (c === canon.canon ? null : canon.canon))}
                onChanged={refetch}
              />
            ))}
          </ul>
        )}
      </FederationCard>
    </div>
  );
};

export default CanonsPanel;
