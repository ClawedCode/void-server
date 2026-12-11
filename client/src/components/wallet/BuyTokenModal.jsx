import { useState } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw, ShoppingCart } from 'lucide-react';
import { API_BASE } from './walletUtils';

// Buy Token Modal
const BuyTokenModal = ({ wallet, walletDetails, token, onClose, onSuccess }) => {
  const [solAmount, setSolAmount] = useState('');
  const [buying, setBuying] = useState(false);

  const handleBuy = async () => {
    if (!solAmount || parseFloat(solAmount) <= 0) {
      toast.error('Enter a valid SOL amount');
      return;
    }

    if (parseFloat(solAmount) > (walletDetails?.balance || 0)) {
      toast.error('Insufficient SOL balance');
      return;
    }

    setBuying(true);
    let data;
    try {
      const res = await fetch(`${API_BASE}/${wallet.id}/buy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tokenMint: token.mint,
          solAmount: parseFloat(solAmount),
        }),
      });
      data = await res.json();
    } catch {
      setBuying(false);
      toast.error('Network error - please try again');
      return;
    }
    setBuying(false);

    if (data.success) {
      toast.success(`Bought ${data.outputAmount?.toLocaleString()} ${token.symbol}!`);
      onSuccess();
    } else if (data.signature) {
      // Transaction was sent but confirmation timed out
      toast.error(
        <div>
          <div>{data.error}</div>
          <a
            href={data.explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--color-primary)] underline"
          >
            View on Solscan →
          </a>
        </div>,
        { duration: 10000 }
      );
    } else {
      toast.error(data.error || 'Buy failed');
    }
  };

  const quickAmounts = [0.01, 0.05, 0.1, 0.5];

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-xl p-6 max-w-md w-full shadow-xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-[var(--color-primary)]/20 flex items-center justify-center flex-shrink-0">
            <ShoppingCart className="w-5 h-5 text-[var(--color-primary)]" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-[var(--color-text-primary)]">
              Buy {token.symbol}
            </h3>
            <p className="text-sm text-[var(--color-text-secondary)]">{token.name}</p>
          </div>
        </div>

        <div className="space-y-4">
          {/* Available Balance */}
          <div className="flex justify-between text-sm">
            <span className="text-[var(--color-text-secondary)]">Available Balance</span>
            <span className="text-[var(--color-primary)] font-mono">
              {walletDetails?.balance?.toFixed(4) || '0'} SOL
            </span>
          </div>

          {/* SOL Amount Input */}
          <div>
            <label className="block text-sm text-[var(--color-text-secondary)] mb-2">
              Amount to Spend (SOL)
            </label>
            <input
              type="number"
              value={solAmount}
              onChange={e => setSolAmount(e.target.value)}
              placeholder="0.0"
              step="0.001"
              min="0"
              className="w-full px-3 py-3 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-lg font-mono text-[var(--color-text-primary)] focus:border-[var(--color-primary)] focus:outline-none"
            />
          </div>

          {/* Quick Amount Buttons */}
          <div className="flex gap-2">
            {quickAmounts.map(amt => (
              <button
                key={amt}
                onClick={() => setSolAmount(amt.toString())}
                className="flex-1 px-2 py-1.5 text-sm bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] transition-colors"
              >
                {amt} SOL
              </button>
            ))}
          </div>

          {/* Max Button */}
          <button
            onClick={() =>
              setSolAmount(Math.max(0, (walletDetails?.balance || 0) - 0.01).toFixed(4))
            }
            className="w-full px-3 py-2 text-sm bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] transition-colors"
          >
            Max (keep 0.01 SOL for fees)
          </button>

          {/* Info */}
          <div className="p-3 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-xs text-[var(--color-text-secondary)]">
            <p>Uses Jupiter aggregator for best swap rates. 1% slippage tolerance.</p>
          </div>
        </div>

        <div className="flex gap-3 mt-6">
          <button onClick={onClose} className="flex-1 btn btn-secondary py-3">
            Cancel
          </button>
          <button
            onClick={handleBuy}
            disabled={buying || !solAmount || parseFloat(solAmount) <= 0}
            className="flex-1 btn btn-primary py-3 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {buying ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Buying...
              </>
            ) : (
              <>
                <ShoppingCart className="w-4 h-4" />
                Buy {token.symbol}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BuyTokenModal;
