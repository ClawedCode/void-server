import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { EmptyState, LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { formatDate } from '../../utils/format';
import { namedProofMessage, proofSummary, signatureProblem } from './burnView.js';

const BTN =
  'text-xs px-2 py-1 rounded border border-border text-text-secondary hover:bg-border/50 disabled:opacity-50 disabled:cursor-not-allowed touch-target min-h-11 sm:min-h-0';
const INPUT =
  'w-full min-w-0 text-sm font-mono rounded border border-border bg-background text-text-primary p-2 focus:outline-none focus:ring-1 focus:ring-primary min-h-11 sm:min-h-0';
const TONES = {
  success: 'text-success',
  warning: 'text-warning',
  muted: 'text-text-secondary',
};

const path = cid => `/api/federation/records/burns/${encodeURIComponent(cid)}`;

// Every burn proof the ledger holds for one record (ADR 0027, 0036): whose burn and how much, its state and why it
// counts or not, where the server learned of it. Below, the owner names a transaction as a burn for this record; it
// is checked on chain at once. `settings` are the burn settings; `onChanged` runs after a proof was named, so the
// history shows the new weight.
const BurnProofs = ({ cid, settings, onChanged }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tx, setTx] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const answer = await apiJson(path(cid)).catch(err => {
      setError(err);
      return null;
    });
    if (answer) setData(answer);
  }, [cid]);

  useEffect(() => {
    load();
  }, [load]);

  const problem = signatureProblem(tx);
  const name = async event => {
    event.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    const answer = await apiJson(`${path(cid)}/proofs`, {
      method: 'POST',
      body: { tx: tx.trim() },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!answer) return;
    const message = namedProofMessage(answer.proof);
    if (message.ok) toast.success(message.text);
    else toast.error(message.text);
    setTx('');
    await load();
    onChanged?.();
  };

  const list = () => {
    if (error) {
      return (
        <LoadError title="Could not load the burn proofs" error={error} onRetry={load} compact />
      );
    }
    if (!data) return <Spinner size={16} inline className="text-text-tertiary" />;
    if (data.proofs.length === 0) {
      return (
        <EmptyState
          compact
          title="No burn proofs yet"
          hint="Burns found on chain, burned here or named below appear here."
          testId={`record-burn-proofs-empty-${cid}`}
        />
      );
    }
    return (
      <ul className="divide-y divide-border" data-testid={`record-burn-proofs-${cid}`}>
        {data.proofs.map(proof => {
          const summary = proofSummary(proof, settings);
          return (
            <li key={proof.tx} className="py-2 space-y-1 min-w-0 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`font-medium ${TONES[summary.tone]}`}>{summary.label}</span>
                <span className="text-text-tertiary">{summary.source}</span>
                {proof.at && (
                  <span className="text-text-tertiary">
                    {formatDate(proof.at, { style: 'short' })}
                  </span>
                )}
              </div>
              {summary.detail && <p className="text-text-secondary">{summary.detail}</p>}
              <p className="font-mono break-all text-text-tertiary">
                {proof.explorerUrl ? (
                  <a
                    href={proof.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:text-text-primary"
                  >
                    {proof.tx}
                  </a>
                ) : (
                  proof.tx
                )}
              </p>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div
      className="w-full rounded border border-border p-2 space-y-2"
      data-testid={`record-burn-proofs-panel-${cid}`}
    >
      {list()}
      <form onSubmit={name} className="space-y-1">
        <label htmlFor={`burn-proof-${cid}`} className="text-xs text-text-secondary">
          Add a burn by its transaction
        </label>
        <div className="flex gap-2">
          <input
            id={`burn-proof-${cid}`}
            value={tx}
            onChange={e => setTx(e.target.value)}
            placeholder="Transaction signature"
            autoComplete="off"
            spellCheck={false}
            className={INPUT}
            data-testid={`record-burn-proof-input-${cid}`}
          />
          <button type="submit" disabled={busy || Boolean(problem)} className={BTN}>
            {busy ? 'Checking…' : 'Check'}
          </button>
        </div>
        {tx && problem && <p className="text-xs text-error">{problem}</p>}
        <p className="text-xs text-text-tertiary">
          The transaction is read from the chain. It counts only if it burned the token burns count
          in, with a memo naming this record: as the author&apos;s burn, or as backing by another
          wallet.
        </p>
      </form>
    </div>
  );
};

export default BurnProofs;
