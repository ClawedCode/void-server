import { useCallback, useState } from 'react';
import toast from 'react-hot-toast';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { confirm, CopyButton, CustomSelect, LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import {
  BTN,
  COPY,
  FIELD,
  MODE_OPTIONS,
  outcomeLabel,
  parseCidList,
  PRIMARY,
  SELECT,
  shortCid,
  stewardLine,
  versionStatusLabel,
  weightLine,
} from './canonsView';
import { ForkBranches, ProposedVersion } from './CanonFork';

const post = (path, body, method = 'POST') =>
  apiJson(`/api/federation/canons/${path}`, { method, ...(body && { body }) }).catch(err => {
    toast.error(err.message);
    return null;
  });

const Section = ({ title, children }) => (
  <section className="space-y-2">
    <h4 className="text-xs font-medium uppercase tracking-wide text-void-fg-muted">{title}</h4>
    {children}
  </section>
);

const Cid = ({ cid, label }) => (
  <span className="inline-flex items-center gap-1 min-w-0">
    <code className="text-xs font-mono truncate min-w-0" title={cid}>
      {shortCid(cid)}
    </code>
    <CopyButton text={cid} label={label} className={COPY} />
  </span>
);

// A steward drafts the next version: the records (one CID per line), the stewards and the threshold, and the open
// proposals it accepts
const DraftForm = ({ view, onDone }) => {
  const [recordsText, setRecordsText] = useState(
    view.versions.find(v => v.cid === view.head)?.records.join('\n') ?? ''
  );
  const [stewardsText, setStewardsText] = useState(view.stewards.join('\n'));
  const [threshold, setThreshold] = useState(String(view.threshold));
  const [accepts, setAccepts] = useState([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const records = parseCidList(recordsText);
  const stewards = stewardsText.split(/\s+/).filter(Boolean);
  const n = Number(threshold);
  const open = view.proposals.filter(p => p.status === 'open');
  const problem = records.invalid.length
    ? `Not a record CID: ${records.invalid[0]}`
    : !stewards.length
      ? 'A canon needs at least one steward.'
      : !Number.isInteger(n) || n < 1 || n > stewards.length
        ? `The threshold must be 1 to ${stewards.length}.`
        : null;

  // Accepting a proposal applies it to the list here, so what is signed is what is shown
  const toggle = proposal => {
    const on = !accepts.includes(proposal.cid);
    setAccepts(a => (on ? [...a, proposal.cid] : a.filter(c => c !== proposal.cid)));
    if (!on) return;
    const removed = new Set(proposal.remove);
    const list = records.cids.filter(c => !removed.has(c));
    for (const cid of proposal.add) if (!list.includes(cid)) list.push(cid);
    setRecordsText(list.join('\n'));
  };

  const submit = async e => {
    e.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    const answer = await post(`${view.canon}/versions`, {
      records: records.cids,
      stewards,
      threshold: n,
      accepts,
      note: note.trim() || null,
    });
    setBusy(false);
    if (!answer) return;
    toast.success(
      view.threshold > 1
        ? 'Version signed. It counts once enough stewards approve it.'
        : 'Version signed.'
    );
    onDone();
  };

  return (
    <form onSubmit={submit} className="space-y-3" data-testid="canon-draft-form">
      {open.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-xs text-void-fg-secondary">Accept proposals</legend>
          {open.map(p => (
            <label key={p.cid} className="flex items-start gap-2 text-sm min-h-[44px] sm:min-h-0">
              <input
                type="checkbox"
                className="mt-1"
                checked={accepts.includes(p.cid)}
                onChange={() => toggle(p)}
              />
              <span>
                +{p.add.length} / −{p.remove.length} by {shortCid(p.author)}
                {p.note ? `: ${p.note}` : ''}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <label className="block text-xs text-void-fg-secondary">
        Records, in order, one CID per line
        <textarea
          className={`${FIELD} font-mono min-h-[6rem]`}
          value={recordsText}
          spellCheck={false}
          onChange={e => setRecordsText(e.target.value)}
        />
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="block text-xs text-void-fg-secondary sm:col-span-2">
          Stewards (public keys, one per line)
          <textarea
            className={`${FIELD} font-mono min-h-[4rem]`}
            value={stewardsText}
            spellCheck={false}
            onChange={e => setStewardsText(e.target.value)}
          />
        </label>
        <label className="block text-xs text-void-fg-secondary">
          Signatures needed
          <input
            type="number"
            min={1}
            className={FIELD}
            value={threshold}
            onChange={e => setThreshold(e.target.value)}
          />
        </label>
      </div>
      <label className="block text-xs text-void-fg-secondary">
        Note (optional)
        <input
          className={FIELD}
          value={note}
          maxLength={2000}
          onChange={e => setNote(e.target.value)}
        />
      </label>
      {problem && <p className="text-sm text-error">{problem}</p>}
      <p className="text-xs text-void-fg-muted">
        The next version needs {stewardLine(view.threshold, view.stewards).toLowerCase()} of the
        current version, and changing stewards follows the same rule.
      </p>
      <button type="submit" className={PRIMARY} disabled={Boolean(problem) || busy}>
        {busy ? 'Signing...' : 'Sign next version'}
      </button>
    </form>
  );
};

// Anyone with a wallet proposes records to add or remove; the stewards decide
const ProposeForm = ({ view, onDone }) => {
  const [addText, setAddText] = useState('');
  const [removeText, setRemoveText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const add = parseCidList(addText);
  const remove = parseCidList(removeText);
  const invalid = [...add.invalid, ...remove.invalid];
  const empty = !add.cids.length && !remove.cids.length;

  const submit = async e => {
    e.preventDefault();
    if (invalid.length || empty || busy) return;
    setBusy(true);
    const answer = await post(`${view.canon}/proposals`, {
      add: add.cids,
      remove: remove.cids,
      note: note.trim() || null,
    });
    setBusy(false);
    if (!answer) return;
    toast.success('Proposal signed. Send its CID to a steward, or let their peers find it.');
    setAddText('');
    setRemoveText('');
    setNote('');
    onDone();
  };

  return (
    <form onSubmit={submit} className="space-y-3" data-testid="canon-propose-form">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block text-xs text-void-fg-secondary">
          Add (record CIDs)
          <textarea
            className={`${FIELD} font-mono min-h-[4rem]`}
            value={addText}
            spellCheck={false}
            onChange={e => setAddText(e.target.value)}
          />
        </label>
        <label className="block text-xs text-void-fg-secondary">
          Remove (record CIDs)
          <textarea
            className={`${FIELD} font-mono min-h-[4rem]`}
            value={removeText}
            spellCheck={false}
            onChange={e => setRemoveText(e.target.value)}
          />
        </label>
      </div>
      <label className="block text-xs text-void-fg-secondary">
        Why (optional)
        <input
          className={FIELD}
          value={note}
          maxLength={2000}
          onChange={e => setNote(e.target.value)}
        />
      </label>
      {invalid.length > 0 && <p className="text-sm text-error">Not a record CID: {invalid[0]}</p>}
      <button type="submit" className={BTN} disabled={invalid.length > 0 || empty || busy}>
        {busy ? 'Signing...' : 'Sign proposal'}
      </button>
    </form>
  );
};

// One canon: its subscription, current records with what happened to each here, versions with their signatures,
// proposals with their weights, and the steward and proposer forms
const CanonDetail = ({ canon, onChanged }) => {
  const [busy, setBusy] = useState(null);
  const [form, setForm] = useState(null); // 'draft' | 'propose' | null
  const [importCid, setImportCid] = useState('');
  const load = useCallback(
    signal => apiJson(`/api/federation/canons/${canon}`, { signal }),
    [canon]
  );
  const { data: view, error, loading, refetch } = useVisibleRefetch(load);

  const run = async (key, fn, success) => {
    setBusy(key);
    const answer = await fn();
    setBusy(null);
    if (!answer) return;
    if (success) toast.success(typeof success === 'function' ? success(answer) : success);
    refetch();
    onChanged();
  };

  if (!view) {
    if (error && !loading) {
      return <LoadError title="Could not load this canon" error={error} onRetry={refetch} />;
    }
    return <Spinner size={16} inline className="text-void-fg-muted my-2" />;
  }

  const sub = view.subscription;
  const head = view.versions.find(v => v.cid === view.head);
  const pending = view.versions.filter(v => v.status === 'pending');
  const others = view.versions.filter(v => v.status !== 'pending').reverse();
  const proposed = view.proposedHead && view.versions.find(v => v.cid === view.proposedHead.cid);

  const follow = async (version, confirmFirst) => {
    if (confirmFirst) {
      const ok = await confirm({
        title: `Follow version ${version.seq}`,
        body: 'The canon follows this branch from now on. Records its list leaves out go out of recall (no memory is deleted), and the other branches are no longer kept on this server.',
        confirmLabel: 'Follow this branch',
      });
      if (!ok) return;
    }
    run(
      version.cid,
      () => post(`${canon}/follow/${version.cid}`),
      `Following version ${version.seq}`
    );
  };

  const unsubscribe = async () => {
    const ok = await confirm({
      title: 'Unsubscribe from this canon',
      body: 'Its memories leave recall and stay in your memory graph; nothing is deleted. Subscribing again brings them back.',
      confirmLabel: 'Unsubscribe',
    });
    if (ok) run('unsubscribe', () => post(`${canon}/unsubscribe`), 'Unsubscribed');
  };

  return (
    <div className="mt-3 space-y-5 border-l-2 border-void-border pl-3" data-testid="canon-detail">
      {view.description && <p className="text-sm text-void-fg-secondary">{view.description}</p>}

      {!view.followed && proposed && (
        <Section title="Choose the version you follow">
          <p className="text-sm text-void-fg-secondary">
            {view.forked
              ? `You do not follow a version of this canon yet, and it forked after version ${proposed.seq}: choose a branch below. It becomes your checkpoint, and the canon goes on along it.`
              : 'You do not follow a version of this canon yet. Confirm this one as your checkpoint: the canon then only moves to versions its stewards sign after it.'}
          </p>
          <ProposedVersion version={proposed} />
          {!view.forked && (
            <button
              type="button"
              className={PRIMARY}
              disabled={busy === proposed.cid}
              onClick={() => follow(proposed, false)}
            >
              Follow version {proposed.seq}
            </button>
          )}
        </Section>
      )}

      {view.forked && (
        <Section title="Forked">
          <p className="text-sm text-warning" role="alert">
            Stewards signed conflicting versions, which means some steward key was misused (a
            retired steward&apos;s key can still sign). The canon is never moved to a branch on its
            own: {view.followed ? `you keep following version ${view.seq}` : 'nothing is followed'}{' '}
            until you choose one.
          </p>
          <ForkBranches
            forks={view.forkPoints}
            onFollow={(v, kept) => follow(v, !kept)}
            busy={busy}
          />
        </Section>
      )}

      {view.earlierForks?.length > 0 && (
        <Section title="Forks you chose at">
          <p className="text-sm text-void-fg-secondary">
            You chose a branch at these forks. Your choice can be changed: following another branch
            moves your checkpoint there and fetches its versions from peers.
          </p>
          <ForkBranches
            forks={view.earlierForks}
            onFollow={v => follow(v, true)}
            busy={busy}
            keepable={false}
          />
        </Section>
      )}

      <Section title="Subscription">
        <div className="flex flex-wrap items-center gap-2">
          {!view.followed ? (
            <p className="text-sm text-void-fg-muted">
              Choose the version you follow before subscribing.
            </p>
          ) : sub?.active ? (
            <>
              <CustomSelect
                className={`${SELECT} min-w-[16rem]`}
                options={MODE_OPTIONS}
                value={sub.mode}
                onChange={mode =>
                  run('mode', () => post(`${canon}/subscription`, { mode }, 'PUT'), 'Saved')
                }
                label="New records"
              />
              <button
                type="button"
                className={BTN}
                disabled={busy === 'sync'}
                onClick={() =>
                  run(
                    'sync',
                    () => post(`${canon}/sync`),
                    a =>
                      `Synced: ${a.fetched} new documents, ${a.imported?.length ?? 0} records tried`
                  )
                }
              >
                {busy === 'sync' ? 'Syncing...' : 'Sync now'}
              </button>
              <button
                type="button"
                className={BTN}
                disabled={busy === 'unsubscribe'}
                onClick={unsubscribe}
              >
                Unsubscribe
              </button>
            </>
          ) : (
            <button
              type="button"
              className={PRIMARY}
              disabled={busy === 'subscribe'}
              onClick={() =>
                run(
                  'subscribe',
                  () => post(`subscribe/${canon}`, { mode: sub?.mode || 'review' }),
                  'Subscribed'
                )
              }
            >
              Subscribe
            </button>
          )}
        </div>
        {view.checkpoint && (
          <p className="text-xs text-void-fg-muted">
            Checkpoint: version {view.versions.find(v => v.cid === view.checkpoint)?.seq ?? '?'} (
            {shortCid(view.checkpoint)}){view.followed ? ` · following version ${view.seq}` : ''}
          </p>
        )}
        <p className="text-xs text-void-fg-muted">
          Recalled under the scope <code className="font-mono break-all">{view.scope}</code>
          {sub?.lastSync ? ` · last sync ${new Date(sub.lastSync).toLocaleString()}` : ''}
        </p>
        {sub?.error && (
          <p className="text-sm text-error" role="alert">
            Last sync: {sub.error}
          </p>
        )}
      </Section>

      <Section title={head ? `Records in version ${head.seq}` : 'Records'}>
        {!head ? (
          <p className="text-sm text-void-fg-muted">
            {proposed
              ? 'Choose the version you follow to see its records.'
              : 'The first version is waiting for its stewards\u2019 signatures.'}
          </p>
        ) : head.records.length === 0 ? (
          <p className="text-sm text-void-fg-muted">This version lists no records.</p>
        ) : (
          <ol className="space-y-1" data-testid="canon-records">
            {head.records.map((cid, i) => (
              <li key={cid} className="flex flex-wrap items-center gap-2 min-w-0 text-sm">
                <span className="text-xs text-void-fg-muted w-6 shrink-0">{i + 1}.</span>
                <Cid cid={cid} label="Copy record CID" />
                {sub && (
                  <span className="text-xs text-void-fg-muted">
                    {outcomeLabel(view.entries[cid]?.outcome)}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        <p className="text-xs text-void-fg-muted">{stewardLine(view.threshold, view.stewards)}</p>
      </Section>

      {pending.length > 0 && (
        <Section title="Waiting for signatures">
          <ul className="space-y-2">
            {pending.map(v => (
              <li key={v.cid} className="flex flex-wrap items-center gap-2 text-sm min-w-0">
                <span>Version {v.seq}</span>
                <Cid cid={v.cid} label="Copy version CID" />
                <span className="text-xs text-void-fg-muted">
                  {v.signers.length} of {v.needed} signatures · {v.records.length} records
                  {v.note ? ` · ${v.note}` : ''}
                </span>
                {view.signer && !v.signers.includes(view.signer) && (
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy === v.cid}
                    onClick={() =>
                      run(v.cid, () => post(`${canon}/approve/${v.cid}`), 'Approval signed')
                    }
                  >
                    Approve
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Proposals">
        {view.proposals.length === 0 ? (
          <p className="text-sm text-void-fg-muted">No proposals held here.</p>
        ) : (
          <ul className="space-y-2" data-testid="canon-proposals">
            {view.proposals.map(p => (
              <li key={p.cid} className="text-sm min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs px-2 py-0.5 rounded bg-void-bg-tertiary text-void-fg-secondary">
                    {p.status === 'accepted' ? 'Accepted' : 'Open'}
                  </span>
                  <span>
                    +{p.add.length} / −{p.remove.length} by {shortCid(p.author)}
                  </span>
                  <Cid cid={p.cid} label="Copy proposal CID" />
                  {weightLine(p.weights, view.weighers) && (
                    <span className="text-xs text-void-fg-muted">
                      {weightLine(p.weights, view.weighers)}
                    </span>
                  )}
                </div>
                {p.note && <p className="text-xs text-void-fg-secondary mt-1">{p.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="History">
        <ul className="space-y-1">
          {others.map(v => (
            <li key={v.cid} className="flex flex-wrap items-center gap-2 text-sm min-w-0">
              <span>Version {v.seq}</span>
              <span className="text-xs text-void-fg-muted">
                {versionStatusLabel(v.status)} · {new Date(v.createdAt).toLocaleString()}
                {v.note ? ` · ${v.note}` : ''}
              </span>
              <Cid cid={v.cid} label="Copy version CID" />
            </li>
          ))}
        </ul>
      </Section>

      <div className="flex flex-wrap gap-2">
        {view.signer && head && (
          <button
            type="button"
            className={BTN}
            onClick={() => setForm(f => (f === 'draft' ? null : 'draft'))}
            aria-expanded={form === 'draft'}
          >
            New version
          </button>
        )}
        {head && (
          <button
            type="button"
            className={BTN}
            onClick={() => setForm(f => (f === 'propose' ? null : 'propose'))}
            aria-expanded={form === 'propose'}
          >
            Propose a change
          </button>
        )}
      </div>
      {form === 'draft' && (
        <DraftForm
          view={view}
          onDone={() => {
            setForm(null);
            refetch();
            onChanged();
          }}
        />
      )}
      {form === 'propose' && (
        <ProposeForm
          view={view}
          onDone={() => {
            setForm(null);
            refetch();
          }}
        />
      )}

      <Section title="Add a document someone sent you">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={e => {
            e.preventDefault();
            const cid = importCid.trim();
            if (!parseCidList(cid).cids.length) return;
            run(
              'import',
              () => post(`import/${cid}`),
              a => `Added the ${a.kind}`
            ).then(() => setImportCid(''));
          }}
        >
          <label className="block text-xs text-void-fg-secondary flex-1 min-w-[12rem]">
            A proposal, approval or version CID
            <input
              className={FIELD}
              value={importCid}
              onChange={e => setImportCid(e.target.value)}
              placeholder="bafkrei..."
              spellCheck={false}
            />
          </label>
          <button type="submit" className={BTN} disabled={busy === 'import' || !importCid.trim()}>
            Add
          </button>
        </form>
      </Section>
    </div>
  );
};

export default CanonDetail;
