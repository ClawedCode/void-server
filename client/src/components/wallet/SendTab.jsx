import { useState } from 'react';
import toast from 'react-hot-toast';
import { Send } from 'lucide-react';
import { API_BASE } from './walletUtils';
import { CopyableKey } from './CopyableKey';

// Send Tab
const SendTab = ({ wallet, onSuccess }) => {
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [tokenMint, setTokenMint] = useState('');
  const [sending, setSending] = useState(false);

  const handleSend = async () => {
    if (!recipient || !amount) {
      toast.error('Recipient and amount required');
      return;
    }

    setSending(true);
    const res = await fetch(`${API_BASE}/${wallet.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient,
        amount: parseFloat(amount),
        tokenMint: tokenMint || null,
      }),
    });
    const data = await res.json();
    setSending(false);

    if (data.success) {
      toast.success(`Transaction sent: ${data.signature.slice(0, 8)}...`);
      onSuccess();
    } else {
      toast.error(data.error);
    }
  };

  const tokens = [
    { mint: '', label: 'SOL', balance: wallet.balance },
    ...(wallet.tokens || []).map(t => ({
      mint: t.mint,
      label: t.symbol,
      balance: t.balance,
    })),
  ];

  return (
    <div className="form-grid">
      <div className="space-y-4">
        {/* Token Selection */}
        <div>
          <label className="block text-sm text-[var(--color-text-secondary)] mb-1">Token</label>
          <select
            value={tokenMint}
            onChange={e => setTokenMint(e.target.value)}
            className="w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-[var(--color-text-primary)]"
          >
            {tokens.map(t => (
              <option key={t.mint} value={t.mint}>
                {t.label} ({t.balance?.toLocaleString() || 0} available)
              </option>
            ))}
          </select>
        </div>

        {/* Recipient */}
        <div>
          <label className="block text-sm text-[var(--color-text-secondary)] mb-1">
            Recipient Address
          </label>
          <input
            type="text"
            value={recipient}
            onChange={e => setRecipient(e.target.value)}
            placeholder="Solana address..."
            className="w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg font-mono text-sm text-[var(--color-text-primary)]"
          />
        </div>

        {/* Amount */}
        <div>
          <label className="block text-sm text-[var(--color-text-secondary)] mb-1">Amount</label>
          <input
            type="number"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="0.0"
            step="0.000001"
            className="w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-[var(--color-text-primary)]"
          />
        </div>

        {/* Send Button */}
        <button
          onClick={handleSend}
          disabled={sending || !recipient || !amount}
          className="btn btn-primary w-full py-3 flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Send className="w-4 h-4" />
          {sending ? 'Sending...' : 'Send Transaction'}
        </button>
      </div>

      {/* Send Info Panel */}
      <div className="bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4">
        <h4 className="font-medium text-[var(--color-text-primary)] mb-3">Transaction Info</h4>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-[var(--color-text-secondary)]">From</span>
            <CopyableKey value={wallet.publicKey} first={6} last={4} />
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--color-text-secondary)]">Available</span>
            <span className="text-[var(--color-text-primary)]">
              {tokens.find(t => t.mint === tokenMint)?.balance?.toLocaleString() || 0}{' '}
              {tokens.find(t => t.mint === tokenMint)?.label}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SendTab;
