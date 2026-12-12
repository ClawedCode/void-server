import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { CopyButton, DiffViewer, LoadError, Modal, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { formatDate } from '../../utils/format';
import { lineDiff } from './lineDiff.js';

const NOTE_MAX = 2000;
const KIND_LABEL = { publish: 'Published', patch: 'Patch' };
const WITHDRAW_BODY =
  'This publishes a permanent notice that the record is withdrawn. The record and its history stay; nothing is deleted. A withdrawn record cannot be patched.';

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

// History of a published record: versions, notes, withdrawal, and the note and withdraw actions.
// `status` is the body of GET /api/federation/records/status; `onChanged` runs after any action succeeds.
const RecordHistory = ({ root, open, onClose, onChanged, status }) => {
  const [history, setHistory] = useState(null);
  const [error, setError] = useState(null);
  const [note, setNote] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // Set synchronously so a fast double click cannot send two requests
  const inFlight = useRef(false);
  const reasonRef = useRef(null);

  const load = useCallback(async () => {
    setError(null);
    const body = await apiJson(`/api/federation/records/history/${encodeURIComponent(root)}`).catch(
      err => {
        setError(err);
        return null;
      }
    );
    if (body) setHistory(body);
  }, [root]);

  useEffect(() => {
    if (!open) return;
    setHistory(null);
    setNote('');
    setReason('');
    setWithdrawing(false);
    load();
  }, [open, load]);

  const act = async (path, text, success, after) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const failure = await apiJson(`/api/federation/records/${path}`, {
      method: 'POST',
      body: text ? { note: text } : {},
    }).then(
      () => null,
      err => err
    );
    inFlight.current = false;
    setBusy(false);
    if (failure) {
      toast.error(failure.message || 'Could not publish');
      return;
    }
    toast.success(success);
    after();
    await load();
    onChanged?.();
  };

  const addNote = () =>
    act(`annotate/${encodeURIComponent(history.head)}`, note.trim(), 'Note published', () =>
      setNote('')
    );
  const withdraw = () =>
    act(`withdraw/${encodeURIComponent(root)}`, reason.trim(), 'Record withdrawn', () => {
      setWithdrawing(false);
      setReason('');
    });

  const canAct = Boolean(status?.available) && history;
  const me = status?.author;
  const textOf = cid => history.versions.find(v => v.cid === cid)?.memory?.text ?? '';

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
          <div className="text-xs text-text-tertiary space-y-1">
            <p>Some records in this history are not available on this server.</p>
            <ul className="font-mono break-all">
              {history.unavailable.map(cid => (
                <li key={cid}>{cid}</li>
              ))}
            </ul>
          </div>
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
