import { useCallback, useEffect, useState } from 'react';
import { Check, HandHeart, Inbox, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import ToggleSwitch from '../ui/ToggleSwitch';
import { apiJson } from '../../utils/api';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { inboxKindLabel, isScope, scopeBadgeClass, scopeLabel } from './memoryScope';
import { DiffViewer, Spinner } from '../ui';
import { singleFlight } from '../../lib/requestGuards.js';
import { correctionChanges, correctionLines, importCidOf, recordFields } from './recordState.js';
import { BurnBadge } from '../federation/BurnControl';
import { endorsementBadge, inboxBurnBadge } from '../federation/burnView.js';

const CATEGORY = /^[a-z][a-z0-9_-]{0,31}$/;

const sourceText = source => {
  if (!source) return '';
  if (source.sourceServerId && source.cid) return `${source.cid} from ${source.sourceServerId}`;
  if (source.sourceServerId) return `peer ${source.sourceServerId}`;
  if (source.cid) return source.cid;
  if (source.chatId) return `chat ${source.chatId}`;
  return '';
};

// Import another author's published record by CID; the server holds it in this inbox for review.
function ImportRecordForm({ onImported }) {
  const [cid, setCid] = useState('');
  const [busy, setBusy] = useState(false);
  // One import at a time: a fast double click cannot send two requests
  const [requests] = useState(singleFlight);

  const submit = e => {
    e.preventDefault();
    const value = importCidOf(cid);
    if (!value) return;
    requests.run(async () => {
      setBusy(true);
      const answer = await apiJson(`/api/federation/records/import/${encodeURIComponent(value)}`, {
        method: 'POST',
      }).catch(err => {
        toast.error(err.message || 'Could not import the record');
        return null;
      });
      setBusy(false);
      if (!answer) return;
      toast.success(answer.message || 'Record imported');
      setCid('');
      onImported();
    });
  };

  return (
    <form
      onSubmit={submit}
      className="flex flex-wrap items-end gap-2"
      data-testid="inbox-import-record"
    >
      <label className="text-xs text-text-secondary flex-1 min-w-48">
        Import a record
        <input
          className="form-input block w-full text-sm mt-1 font-mono"
          value={cid}
          onChange={e => setCid(e.target.value)}
          placeholder="Record CID"
          autoComplete="off"
          spellCheck={false}
          data-testid="inbox-import-cid"
        />
      </label>
      <button
        type="submit"
        className="btn btn-primary flex items-center gap-1 touch-target min-h-11 sm:min-h-0"
        disabled={busy || !cid.trim()}
        data-testid="inbox-import-button"
      >
        {busy && <Spinner size={16} inline />}
        Import
      </button>
    </form>
  );
}

// One pending memory: edit text, category and scope, then approve or dismiss.
// `recordBurns`: the inbox answer's verified burns of record items (ADR 0027), shown as a badge on a record item
function InboxItem({ item, recordBurns, selected, onSelect, onDone }) {
  const [text, setText] = useState(item.proposed.text);
  const [category, setCategory] = useState(item.proposed.category);
  const [scope, setScope] = useState(item.proposed.scope);
  const [busy, setBusy] = useState(false);

  // A correction updates an imported memory in place; the server refuses a scope edit on it
  const isCorrection = Boolean(item.source?.memoryId);
  const edits = {
    ...(text.trim() !== item.proposed.text && { content: text.trim() }),
    ...(category !== item.proposed.category && { category }),
    ...(!isCorrection && scope !== item.proposed.scope && { scope }),
  };
  const invalid = !text.trim() || !CATEGORY.test(category) || (!isCorrection && !isScope(scope));
  const from = sourceText(item.source);
  const isRecord = item.kind === 'record';
  const burn = inboxBurnBadge(item, recordBurns);
  // Other wallets' backing of the record (ADR 0036), shown apart from its author's burn
  const backed =
    burn && recordBurns?.weights
      ? endorsementBadge(recordBurns.weights[item.source.cid], recordBurns.mint)
      : null;
  // What a correction changes besides the text, against what the memory has now
  const changes = isCorrection
    ? correctionChanges(item.previous, {
        context: item.proposed.context,
        category,
        tags: item.proposed.tags,
        importance: item.proposed.importance,
      })
    : [];

  const act = async action => {
    setBusy(true);
    const result = await apiJson(`/api/memories/inbox/${item.id}/${action}`, {
      method: 'POST',
      body: action === 'approve' ? edits : {},
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!result) return;
    toast.success(
      action !== 'approve'
        ? 'Dismissed'
        : result.updated
          ? `Updated ${result.memory.id}`
          : `Saved as ${result.memory.id}`
    );
    onDone();
  };

  return (
    <div className="card space-y-3" data-testid={`inbox-item-${item.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={selected}
          onChange={e => onSelect(e.target.checked)}
          data-testid={`inbox-select-${item.id}`}
          aria-label="Select"
        />
        <span className="badge badge-info">{inboxKindLabel(item.kind)}</span>
        {burn && <BurnBadge badge={burn} testId={`inbox-burn-${item.id}`} />}
        {backed && (
          <BurnBadge badge={backed} icon={HandHeart} testId={`inbox-backing-${item.id}`} />
        )}
        {item.signals?.length > 0 && (
          <span
            className="badge badge-warning"
            title={`Looks like a prompt injection: ${item.signals.join(', ')}. Read it before approving.`}
            data-testid={`inbox-signals-${item.id}`}
          >
            Suspicious: {item.signals.join(', ')}
          </span>
        )}
        {!isCorrection && (
          <span className={`px-2 py-0.5 rounded border ${scopeBadgeClass(scope)}`}>
            {scopeLabel(scope)}
          </span>
        )}
        <span className="text-text-tertiary break-words min-w-0">
          {item.reason}
          {from && ` · ${from}`} · {new Date(item.createdAt).toLocaleString()}
        </span>
      </div>
      {burn && (
        // The badge's explanation as text too: a title tooltip is out of reach on touch
        <p className="text-xs text-text-secondary" data-testid={`inbox-burn-note-${item.id}`}>
          {burn.title}
        </p>
      )}
      {isCorrection && (
        <div className="space-y-2" data-testid={`inbox-correction-${item.id}`}>
          <h3 className="text-sm font-semibold text-text-primary">
            Correction to an imported memory
          </h3>
          <DiffViewer
            lines={correctionLines(item.previous?.text, text)}
            label="Changes to the imported memory"
            emptyLabel="No changes to the text."
            className="rounded border border-border bg-surface-raised py-1 max-w-full overflow-x-auto"
            testId={`inbox-diff-${item.id}`}
          />
          {changes.length > 0 && (
            <ul
              className="text-xs text-text-secondary space-y-1"
              data-testid={`inbox-field-changes-${item.id}`}
            >
              {changes.map(change => (
                <li key={change.field} className="break-words whitespace-pre-wrap">
                  <span className="font-semibold text-text-primary">{change.field}:</span> was{' '}
                  {change.was} → now {change.now}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <textarea
        className="form-input w-full text-sm"
        rows={3}
        value={text}
        onChange={e => setText(e.target.value)}
        data-testid={`inbox-text-${item.id}`}
      />
      {isRecord && (
        <div
          className="text-xs text-text-secondary space-y-1"
          data-testid={`inbox-fields-${item.id}`}
        >
          {recordFields(item.proposed).map(field => (
            <p key={field.key} className="break-words whitespace-pre-wrap">
              <span className="font-semibold text-text-primary">{field.label}:</span> {field.text}
            </p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-text-secondary">
          Category
          <input
            className="form-input block text-sm mt-1"
            value={category}
            onChange={e => setCategory(e.target.value)}
            data-testid={`inbox-category-${item.id}`}
          />
        </label>
        {!isCorrection && (
          <label className="text-xs text-text-secondary">
            Scope
            <input
              className="form-input block text-sm mt-1"
              value={scope}
              onChange={e => setScope(e.target.value.trim())}
              placeholder="shared, space:<id> or person:<id>"
              data-testid={`inbox-scope-${item.id}`}
            />
          </label>
        )}
        <div className="flex flex-wrap gap-2 ml-auto">
          <button
            className="btn btn-secondary flex items-center gap-1 touch-target min-h-11 sm:min-h-0"
            onClick={() => act('dismiss')}
            disabled={busy}
            data-testid={`inbox-dismiss-${item.id}`}
          >
            <X size={16} /> Dismiss
          </button>
          <button
            className="btn btn-primary flex items-center gap-1 touch-target min-h-11 sm:min-h-0"
            onClick={() => act('approve')}
            disabled={busy || invalid}
            title={invalid ? 'Text, a lowercase category and a valid scope are required' : ''}
            data-testid={`inbox-approve-${item.id}`}
          >
            {busy ? <Spinner size={16} inline /> : <Check size={16} />}
            {Object.keys(edits).length ? 'Approve edited' : 'Approve'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Memories waiting for review: model proposals (unless auto-approved) and federation/IPFS imports.
export default function MemoryInboxPanel({ onCount }) {
  const [inbox, setInbox] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [confirmBulk, setConfirmBulk] = useState(null); // 'approve' | 'dismiss'
  const [working, setWorking] = useState(false);
  const { on, off } = useWebSocket();

  const load = useCallback(async () => {
    const data = await apiJson('/api/memories/inbox').catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    setInbox(data);
    onCount?.(data.count);
    setSelected(prev => new Set([...prev].filter(id => data.items.some(i => i.id === id))));
  }, [onCount]);

  useEffect(() => {
    load();
  }, [load]);

  // Another tab, a chat or a federation sync changed the inbox
  useEffect(() => {
    const refresh = () => load();
    on('memory:inbox', refresh);
    return () => off('memory:inbox', refresh);
  }, [on, off, load]);

  const toggleAutoApprove = async enabled => {
    const data = await apiJson('/api/memories/inbox/settings', {
      method: 'PUT',
      body: { autoApproveModel: enabled },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    setInbox(prev => ({ ...prev, settings: data.settings }));
    toast.success(
      enabled ? 'Model memories are saved without review' : 'Model memories wait for review'
    );
  };

  const runBulk = async action => {
    setWorking(true);
    const data = await apiJson('/api/memories/inbox/bulk', {
      method: 'POST',
      body: { action, ids: [...selected] },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setWorking(false);
    setConfirmBulk(null);
    if (!data) return;
    const verb = action === 'approve' ? 'Approved' : 'Dismissed';
    if (data.failed.length)
      toast.error(
        `${verb} ${data.done.length}; ${data.failed.length} failed: ${data.failed[0].error}`
      );
    else toast.success(`${verb} ${data.done.length}`);
    load();
  };

  if (!inbox) {
    return (
      <div className="card flex items-center gap-2 text-text-secondary">
        <Spinner size={16} inline /> Loading inbox…
      </div>
    );
  }

  const allSelected = inbox.items.length > 0 && selected.size === inbox.items.length;

  return (
    <div className="space-y-4" data-testid="memory-inbox">
      <div className="card space-y-3">
        <div className="flex items-center gap-3">
          <Inbox className="w-6 h-6 text-primary" />
          <div className="flex-1">
            <h2 className="text-lg font-semibold text-text-primary">Memory inbox</h2>
            <p className="text-sm text-text-secondary">
              Memories the model proposed and memories received from peers or IPFS wait here.
              Nothing is saved or embedded until you approve it. {inbox.count} of {inbox.cap}{' '}
              pending.
            </p>
          </div>
          <button
            className="btn btn-secondary"
            onClick={load}
            title="Refresh"
            data-testid="inbox-refresh"
          >
            <RefreshCw size={16} />
          </button>
        </div>
        <div data-testid="inbox-auto-approve-toggle">
          <ToggleSwitch
            enabled={inbox.settings.autoApproveModel}
            onChange={toggleAutoApprove}
            label="Save model memories without review"
          />
          <p className="text-xs text-text-tertiary mt-1">
            Federation and IPFS imports always wait for review.
          </p>
        </div>
        <ImportRecordForm onImported={load} />
      </div>

      {inbox.items.length === 0 ? (
        <div className="card text-sm text-text-secondary" data-testid="inbox-empty">
          Nothing to review.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={e =>
                  setSelected(e.target.checked ? new Set(inbox.items.map(i => i.id)) : new Set())
                }
                data-testid="inbox-select-all"
              />
              Select all
            </label>
            {selected.size > 0 && !confirmBulk && (
              <>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setConfirmBulk('approve')}
                  data-testid="inbox-bulk-approve"
                >
                  Approve {selected.size}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setConfirmBulk('dismiss')}
                  data-testid="inbox-bulk-dismiss"
                >
                  Dismiss {selected.size}
                </button>
              </>
            )}
            {confirmBulk && (
              <div className="flex items-center gap-2 text-sm" data-testid="inbox-bulk-confirm">
                <span className="text-warning">
                  {confirmBulk === 'approve'
                    ? `Save ${selected.size} memories as proposed (without edits)?`
                    : `Dismiss ${selected.size} memories?`}
                </span>
                <button
                  className={`btn btn-sm ${confirmBulk === 'approve' ? 'btn-primary' : 'btn-danger'}`}
                  onClick={() => runBulk(confirmBulk)}
                  disabled={working}
                  data-testid="inbox-bulk-confirm-button"
                >
                  {working ? <Spinner size={14} inline /> : 'Confirm'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setConfirmBulk(null)}
                  disabled={working}
                  data-testid="inbox-bulk-cancel"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
          {inbox.items.map(item => (
            <InboxItem
              key={item.id}
              item={item}
              recordBurns={inbox.recordBurns}
              selected={selected.has(item.id)}
              onSelect={checked =>
                setSelected(prev => {
                  const next = new Set(prev);
                  if (checked) next.add(item.id);
                  else next.delete(item.id);
                  return next;
                })
              }
              onDone={load}
            />
          ))}
        </>
      )}
    </div>
  );
}
