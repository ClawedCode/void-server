import { useCallback, useEffect, useState } from 'react';
import { Flame } from 'lucide-react';
import toast from 'react-hot-toast';
import { Modal, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { amountProblem, burnBadge, confirmOf, quoteRows, tokenLabel } from './burnView.js';

const BTN =
  'text-xs px-2 py-1 rounded border border-border text-text-secondary hover:bg-border/50 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';
const TONES = {
  success: 'bg-success/10 text-success border-success/30',
  warning: 'bg-warning/10 text-warning border-warning/30',
  muted: 'bg-surface text-text-secondary border-border',
};
const INPUT =
  'w-full text-sm rounded border border-border bg-background text-text-primary p-2 focus:outline-none focus:ring-1 focus:ring-primary min-h-11 sm:min-h-0';

const path = cid => `/api/federation/records/burns/${encodeURIComponent(cid)}`;

// The burn confirmation (ADR 0027): asks the server for a quote, shows exactly what will be burned, and burns only
// after the owner ticks that it cannot be undone and confirms. A new amount asks for a new quote.
const BurnDialog = ({ cid, open, onClose, onBurned }) => {
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState(null);
  const [amount, setAmount] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);

  const ask = useCallback(
    async chosen => {
      setBusy(true);
      setError(null);
      setUnderstood(false);
      const answer = await apiJson(`${path(cid)}/quote`, {
        method: 'POST',
        body: chosen ? { amount: chosen } : {},
      }).then(
        body => ({ body }),
        err => ({ err })
      );
      setBusy(false);
      if (answer.err) {
        setQuote(null);
        setError(answer.err.message);
        return;
      }
      setQuote(answer.body.quote);
      setAmount(answer.body.quote.amount);
    },
    [cid]
  );

  useEffect(() => {
    if (!open) return;
    setQuote(null);
    setAmount('');
    ask();
  }, [open, ask]);

  const burn = async () => {
    setBusy(true);
    const answer = await apiJson(`${path(cid)}/burn`, {
      method: 'POST',
      body: { quoteId: quote.id, confirm: confirmOf(quote) },
    }).then(
      body => ({ body }),
      err => ({ err })
    );
    setBusy(false);
    if (answer.err) {
      toast.error(answer.err.message);
      // A used or expired quote cannot be retried: ask again
      ask(amount);
      return;
    }
    const { state, tx } = answer.body;
    if (state === 'failed') toast.error('The network refused the burn; nothing was burned');
    else
      toast.success(
        state === 'verified'
          ? 'Burned and verified on chain'
          : `Burn sent (${tx.slice(0, 8)}…); it counts once finalized on chain`
      );
    onBurned?.();
    onClose();
  };

  const changed = quote && amount.trim() !== quote.amount;
  const problem = amountProblem(amount);

  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      title="Burn tokens for this record"
      description="Burned tokens are destroyed on chain. This cannot be undone or refunded."
      size="narrow"
      testId="record-burn-modal"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="btn btn-secondary">
            Cancel
          </button>
          <button
            type="button"
            onClick={burn}
            disabled={busy || !quote || changed || !understood}
            className="btn btn-danger"
            data-testid="record-burn-confirm"
          >
            {quote ? `Burn ${quote.amount} ${tokenLabel(quote.mint)}` : 'Burn'}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        {error && (
          <p className="text-error" role="alert" data-testid="record-burn-error">
            {error}
          </p>
        )}
        {!quote && !error && <Spinner center label="Reading the wallet" />}
        {(quote || error) && (
          <div className="space-y-1">
            <label htmlFor={`burn-amount-${cid}`} className="text-text-secondary">
              Amount
            </label>
            <div className="flex gap-2">
              <input
                id={`burn-amount-${cid}`}
                value={amount}
                onChange={e => setAmount(e.target.value)}
                inputMode="decimal"
                className={INPUT}
                data-testid="record-burn-amount"
              />
              <button
                type="button"
                onClick={() => ask(amount.trim())}
                disabled={busy || Boolean(problem)}
                className={BTN}
              >
                Update
              </button>
            </div>
            {amount && problem && <p className="text-xs text-error">{problem}</p>}
          </div>
        )}
        {quote && (
          <>
            <dl
              className="rounded border border-border divide-y divide-border"
              data-testid="record-burn-quote"
            >
              {quoteRows(quote).map(([label, value]) => (
                <div key={label} className="flex flex-col sm:flex-row sm:gap-3 p-2 min-w-0">
                  <dt className="text-text-secondary sm:w-32 shrink-0">{label}</dt>
                  <dd className="font-mono text-xs break-all text-text-primary">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-text-tertiary">
              The memo binds the burn to this record, so anyone can check it on chain. This quote
              expires at {new Date(quote.expiresAt).toLocaleTimeString()}.
            </p>
            <label className="flex items-start gap-2 cursor-pointer min-h-11 sm:min-h-0">
              <input
                type="checkbox"
                className="mt-1"
                checked={understood}
                disabled={changed}
                onChange={e => setUnderstood(e.target.checked)}
                data-testid="record-burn-understood"
              />
              <span className="text-text-primary">
                I understand that {quote.amount} {tokenLabel(quote.mint)} will be destroyed on{' '}
                {quote.network} and cannot be recovered.
              </span>
            </label>
          </>
        )}
      </div>
    </Modal>
  );
};

// One record's burn in a history: the verified weight, and Burn for a record this server signed while burning is on.
// `weight` is the history answer's burns[cid]; `burns` is GET /api/federation/records/burns/settings (null hides
// the Burn button); `canBurn` says this server signed the record; `onChanged` runs after a burn.
const BurnControl = ({ cid, weight, burns, canBurn, onChanged }) => {
  const [open, setOpen] = useState(false);
  const badge = burnBadge(weight, burns?.settings?.mint);
  const offerBurn = canBurn && burns?.settings?.burning === true;
  if (!badge && !offerBurn) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={`record-burn-${cid}`}>
      {badge && (
        <span
          className={`text-xs px-2 py-0.5 rounded border inline-flex items-center gap-1 ${TONES[badge.tone]}`}
          title={badge.title}
        >
          <Flame size={12} aria-hidden="true" />
          {badge.label}
        </span>
      )}
      {offerBurn && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={BTN}
          data-testid={`record-burn-open-${cid}`}
        >
          Burn {tokenLabel(burns.settings.mint)}
        </button>
      )}
      {open && (
        <BurnDialog cid={cid} open={open} onClose={() => setOpen(false)} onBurned={onChanged} />
      )}
    </div>
  );
};

export default BurnControl;
