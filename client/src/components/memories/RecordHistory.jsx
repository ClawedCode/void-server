import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { CopyButton, DiffViewer, LoadError, Modal, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { formatDate } from '../../utils/format';
import { latestOnly, singleFlight } from '../../lib/requestGuards.js';
import { lineDiff } from './lineDiff.js';
import { patchFieldsOf, patchFormOf } from './recordPatch.js';
import RemotePinControl from '../federation/RemotePinControl';
import BurnControl from '../federation/BurnControl';

const NOTE_MAX = 2000;
const KIND_LABEL = { publish: 'Published', patch: 'Patch' };
const WITHDRAW_BODY =
  'This publishes a notice that the record is withdrawn, which cannot be undone. The record and its history stay; nothing is deleted. A withdrawn record cannot be patched.';

const buttonClass =
  'text-xs px-2 py-1 rounded border border-border text-text-secondary hover:bg-border/50 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';
const dangerButtonClass =
  'text-xs px-2 py-1 rounded border border-error/40 text-error hover:bg-error/10 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';
const tagClass = 'text-xs px-2 py-0.5 rounded border';
const inputClass =
  'w-full text-sm rounded border border-border bg-background text-text-primary p-2 focus:outline-none focus:ring-1 focus:ring-primary';

const shortKey = key => (key.length > 16 ? `${key.slice(0, 12)}…` : key);

// A note field with a character counter. Text is plain; it is only ever rendered as text.
const NoteField = ({ id, value, onChange, label, placeholder, inputRef }) => (
  <div className="space-y-1">
    <label htmlFor={id} className="text-sm text-text-secondary">
      {label}
    </label>
    <textarea
      id={id}
      ref={inputRef}
      value={value}
      onChange={e => onChange(e.target.value.slice(0, NOTE_MAX))}
      maxLength={NOTE_MAX}
      rows={3}
      placeholder={placeholder}
      className={inputClass}
    />
    <p className="text-xs text-text-tertiary text-right">
      {value.length} / {NOTE_MAX}
    </p>
  </div>
);

const Person = ({ author, me }) => (
  <span title={author}>{author === me ? 'you' : shortKey(author)}</span>
);

// A labelled field of the patch editor
const Field = ({ id, label, children }) => (
  <div className="space-y-1 min-w-0">
    <label htmlFor={id} className="text-sm text-text-secondary">
      {label}
    </label>
    {children}
  </div>
);

// Edit the current version of an own record no memory points at, and publish the changes as a patch
const RecordPatchEditor = ({ root, current, busy, onPublish, onCancel }) => {
  const [form, setForm] = useState(() => patchFormOf(current));
  const [note, setNote] = useState('');
  const { memory, problem } = patchFieldsOf(current, form);
  const set = key => e => setForm(previous => ({ ...previous, [key]: e.target.value }));
  const id = key => `record-patch-${key}-${root}`;
  return (
    <div className="space-y-3" data-testid="record-patch-editor">
      <Field id={id('text')} label="Text">
        <textarea
          id={id('text')}
          value={form.text}
          onChange={set('text')}
          rows={4}
          className={inputClass}
        />
      </Field>
      <Field id={id('context')} label="Context">
        <textarea
          id={id('context')}
          value={form.context}
          onChange={set('context')}
          rows={2}
          className={inputClass}
        />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Field id={id('category')} label="Category">
          <input
            id={id('category')}
            value={form.category}
            onChange={set('category')}
            className={inputClass}
          />
        </Field>
        <Field id={id('tags')} label="Tags (comma separated)">
          <input id={id('tags')} value={form.tags} onChange={set('tags')} className={inputClass} />
        </Field>
        <Field id={id('importance')} label="Importance (0 to 1)">
          <input
            id={id('importance')}
            type="number"
            min="0"
            max="1"
            step="0.05"
            value={form.importance}
            onChange={set('importance')}
            className={inputClass}
          />
        </Field>
      </div>
      <NoteField
        id={id('note')}
        value={note}
        onChange={setNote}
        label="Note (optional)"
        placeholder="Why it changed"
      />
      {problem && (
        <p className="text-xs text-text-secondary" data-testid="record-patch-problem">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onPublish({ memory, note: note.trim() })}
          disabled={busy || Boolean(problem)}
          className={buttonClass}
          data-testid="record-patch-publish"
        >
          Publish patch
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className={buttonClass}>
          Cancel
        </button>
      </div>
    </div>
  );
};

// History of a published record: versions, notes, withdrawal, and the note and withdraw actions. For an own record
// no memory points at (`memoryId` null in the answer) also Restore to graph and a patch editor.
// `status` is the body of GET /api/federation/records/status; `onChanged` runs after any action succeeds.
const RecordHistory = ({ root, open, onClose, onChanged, status }) => {
  const [history, setHistory] = useState(null);
  // Remote pins on Pinata (GET /api/federation/records/remote-pins); null hides the pin actions
  const [remotePins, setRemotePins] = useState(null);
  // Record burn settings (GET /api/federation/records/burns/settings); null hides Burn and Check the chain
  const [burns, setBurns] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(null);
  const [note, setNote] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // One action at a time: a fast double click cannot send two requests
  const [actions] = useState(singleFlight);
  // Only the answer for the record shown now counts: a slow one for a closed or other record is ignored
  const [requests] = useState(latestOnly);
  const reasonRef = useRef(null);

  const load = useCallback(async () => {
    const token = requests.begin();
    setError(null);
    const answer = await apiJson(
      `/api/federation/records/history/${encodeURIComponent(root)}`
    ).then(
      body => ({ body }),
      err => ({ err })
    );
    if (!requests.isCurrent(token)) return;
    if (answer.err) setError(answer.err);
    else setHistory(answer.body);
  }, [root, requests]);

  // Read on open and after a pin action; a failure only hides the pin actions
  const loadRemotePins = useCallback(async () => {
    const answer = await apiJson('/api/federation/records/remote-pins').catch(() => null);
    setRemotePins(answer);
  }, []);

  const loadBurns = useCallback(async () => {
    const answer = await apiJson('/api/federation/records/burns/settings').catch(() => null);
    setBurns(answer);
  }, []);

  useEffect(() => {
    if (!open) {
      requests.invalidate();
      return;
    }
    setHistory(null);
    setNote('');
    setReason('');
    setWithdrawing(false);
    setEditing(false);
    load();
    loadRemotePins();
    loadBurns();
  }, [open, load, loadRemotePins, loadBurns, requests]);

  // Read the chain for burns by the record's author (ADR 0027), then show the history again
  const scanChain = async () => {
    setScanning(true);
    const answer = await apiJson(
      `/api/federation/records/burns/scan/${encodeURIComponent(history.author)}`,
      { method: 'POST' }
    ).catch(err => {
      toast.error(err.message);
      return null;
    });
    setScanning(false);
    if (!answer) return;
    toast.success(
      answer.skipped ||
        (answer.found
          ? `Found ${answer.found} new burn${answer.found === 1 ? '' : 's'}`
          : 'No new burns found')
    );
    await load();
  };
  const burnOf = (cid, author) => (
    <BurnControl
      cid={cid}
      weight={history.burns?.[cid]}
      burns={burns}
      canBurn={author === me}
      author={author}
      onChanged={load}
    />
  );

  // `body` is the JSON body; `success` the toast text, or a function of the answer
  const act = (path, body, success, after) =>
    actions.run(async () => {
      setBusy(true);
      const { answer, failure } = await apiJson(`/api/federation/records/${path}`, {
        method: 'POST',
        body,
      }).then(
        result => ({ answer: result }),
        err => ({ failure: err })
      );
      setBusy(false);
      if (failure) {
        toast.error(failure.message || 'Could not publish');
        return;
      }
      toast.success(typeof success === 'function' ? success(answer) : success);
      after?.();
      await load();
      onChanged?.();
    });

  const noteBody = text => (text ? { note: text } : {});
  const addNote = () =>
    act(
      `annotate/${encodeURIComponent(history.head)}`,
      noteBody(note.trim()),
      'Note published',
      () => setNote('')
    );
  const withdraw = () =>
    act(`withdraw/${encodeURIComponent(root)}`, noteBody(reason.trim()), 'Record withdrawn', () => {
      setWithdrawing(false);
      setReason('');
    });
  const restore = () =>
    act(`restore/${encodeURIComponent(root)}`, {}, answer => `Restored as memory ${answer.id}`);
  const publishPatch = ({ memory, note: patchNote }) =>
    act(
      `patch-record/${encodeURIComponent(root)}`,
      { memory, ...noteBody(patchNote) },
      'Patch published',
      () => setEditing(false)
    );

  const canAct = Boolean(status?.available) && history;
  const me = status?.author;
  const textOf = cid => history.versions.find(v => v.cid === cid)?.memory?.text ?? '';
  const dropped = new Set(history?.dropped ?? []);
  // An own record whose memory is gone from the graph
  const orphan = history?.memoryId === null;
  const canPatchRecord = canAct && history.own && orphan && !history.withdrawn;

  const body = () => {
    if (error) {
      return <LoadError title="Could not load the history" error={error} onRetry={load} compact />;
    }
    if (!history) return <Spinner center label="Loading history" />;
    const wasRejected = history.rejected?.length || 0;
    return (
      <div className="space-y-4" data-testid="record-history">
        {history.withdrawn && (
          <div className="rounded border border-warning/30 bg-warning/10 p-3 text-sm text-text-primary">
            <p className="font-medium">
              Withdrawn {formatDate(history.withdrawn.createdAt, { style: 'short' })}
            </p>
            {history.withdrawn.note && (
              <p className="mt-1 whitespace-pre-wrap break-words text-text-secondary">
                {history.withdrawn.note}
              </p>
            )}
            <div className="mt-2">{burnOf(history.withdrawn.cid, history.author)}</div>
          </div>
        )}

        {burns?.settings?.verify && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
            <span>
              Burns count once verified on {burns.settings.network}; unburned records stay valid.
            </span>
            <button
              type="button"
              onClick={scanChain}
              disabled={scanning}
              className={buttonClass}
              data-testid="record-burn-scan"
            >
              {scanning ? 'Checking…' : 'Check the chain for burns'}
            </button>
          </div>
        )}

        <ol className="space-y-3">
          {history.versions.map(version => (
            <li
              key={version.cid}
              className="rounded border border-border p-3 space-y-2"
              data-testid={`record-version-${version.cid}`}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                <span className="font-medium text-text-primary">
                  {KIND_LABEL[version.kind] || version.kind}
                </span>
                <span>{formatDate(version.createdAt, { style: 'short' })}</span>
                <span>
                  by <Person author={version.author} me={me} />
                </span>
                <span
                  className={`${tagClass} ${
                    version.status === 'current'
                      ? 'bg-success/10 text-success border-success/30'
                      : 'bg-surface text-text-secondary border-border'
                  }`}
                >
                  {version.status === 'current' ? 'Current' : 'Superseded'}
                </span>
              </div>
              <div className="flex items-center gap-1 text-xs font-mono text-text-tertiary min-w-0">
                <span className="truncate" title={version.cid}>
                  {version.cid}
                </span>
                <CopyButton text={version.cid} label="Copy record CID" className="touch-target" />
              </div>
              <RemotePinControl cid={version.cid} status={remotePins} onChanged={loadRemotePins} />
              {burnOf(version.cid, version.author)}
              {version.note && (
                <p className="text-sm whitespace-pre-wrap break-words text-text-secondary">
                  {version.note}
                </p>
              )}
              {version.kind === 'patch' && version.target ? (
                <DiffViewer
                  lines={lineDiff(textOf(version.target), version.memory?.text)}
                  label="Changes from the previous version"
                  testId={`record-diff-${version.cid}`}
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap break-words text-text-primary">
                  {version.memory?.text}
                </p>
              )}
            </li>
          ))}
        </ol>

        {history.annotations.length > 0 && (
          <section className="space-y-2" aria-label="Notes">
            <h3 className="text-sm font-semibold text-text-primary">Notes</h3>
            <ul className="space-y-2">
              {history.annotations.map(item => (
                <li key={item.cid} className="rounded border border-border p-2 text-sm">
                  <div className="text-xs text-text-secondary">
                    <Person author={item.author} me={me} />
                    {' · '}
                    {formatDate(item.createdAt, { style: 'short' })}
                  </div>
                  <p className="whitespace-pre-wrap break-words text-text-primary">{item.note}</p>
                  <div className="mt-1">{burnOf(item.cid, item.author)}</div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {wasRejected > 0 && (
          <p className="text-xs text-text-tertiary">
            {wasRejected} {wasRejected === 1 ? 'record' : 'records'} in this history{' '}
            {wasRejected === 1 ? 'was' : 'were'} ignored because they do not follow the rules.
          </p>
        )}

        {history.unavailable?.length > 0 && (
          <div className="text-xs text-text-tertiary space-y-1" data-testid="record-unavailable">
            <p>
              Some records in this history are not available on this server. A dropped record was
              removed from the mirror; importing its CID in the Memory Inbox brings it back.
            </p>
            <ul className="space-y-1">
              {history.unavailable.map(cid => (
                <li key={cid} className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-mono break-all min-w-0">{cid}</span>
                  <span className={`${tagClass} bg-surface text-text-secondary border-border`}>
                    {dropped.has(cid) ? 'Dropped' : 'Missing'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {orphan && (
          <section
            className="space-y-3 border-t border-border pt-3"
            aria-label="No memory"
            data-testid="record-orphan"
          >
            <p className="text-sm text-text-secondary">
              No memory on this server points at this record. Restore it to the graph as a shared
              memory saying what the current version says
              {history.own && !history.withdrawn ? ', or edit the record and publish a patch' : ''}.
            </p>
            {editing ? (
              <RecordPatchEditor
                root={root}
                current={history.versions.find(v => v.cid === history.head)?.memory}
                busy={busy}
                onPublish={publishPatch}
                onCancel={() => setEditing(false)}
              />
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={restore}
                  disabled={busy}
                  className={buttonClass}
                  data-testid="record-restore"
                >
                  Restore to graph
                </button>
                {canPatchRecord && (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    disabled={busy}
                    className={buttonClass}
                    data-testid="record-patch-edit"
                  >
                    Edit and publish a patch
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {canAct && (
          <div className="space-y-3 border-t border-border pt-3">
            <NoteField
              id={`record-note-${root}`}
              value={note}
              onChange={setNote}
              label="Add a note"
              placeholder="A note anyone reading this history will see"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={addNote}
                disabled={busy || !note.trim()}
                className={buttonClass}
                data-testid="record-add-note"
              >
                Add a note
              </button>
              {history.own && !history.withdrawn && (
                <button
                  type="button"
                  onClick={() => setWithdrawing(true)}
                  disabled={busy}
                  className={dangerButtonClass}
                  data-testid="record-withdraw"
                >
                  Withdraw
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Record history"
        size="lg"
        testId="record-history-modal"
      >
        {body()}
      </Modal>
      <Modal
        open={open && withdrawing}
        onClose={() => !busy && setWithdrawing(false)}
        title="Withdraw this record?"
        description={WITHDRAW_BODY}
        size="narrow"
        initialFocusRef={reasonRef}
        testId="record-withdraw-modal"
        footer={
          <>
            <button
              type="button"
              onClick={() => setWithdrawing(false)}
              disabled={busy}
              className="btn btn-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={withdraw}
              disabled={busy}
              className="btn btn-danger"
              data-testid="record-withdraw-confirm"
            >
              Withdraw
            </button>
          </>
        }
      >
        <NoteField
          id={`record-withdraw-reason-${root}`}
          inputRef={reasonRef}
          value={reason}
          onChange={setReason}
          label="Reason (optional)"
        />
      </Modal>
    </>
  );
};

export default RecordHistory;
