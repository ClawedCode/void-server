import { useState } from 'react';
import toast from 'react-hot-toast';
import { Send } from 'lucide-react';
import { API_BASE } from './walletUtils';
import { apiJson } from '../../utils/api';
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
    const data = await apiJson(`${API_BASE}/${wallet.id}/send`, {
      method: 'POST',
      body: { recipient, amount: parseFloat(amount), tokenMint: tokenMint || null },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSending(false);
    if (!data) return;
    toast.success(`Transaction sent: ${data.signature.slice(0, 8)}...`);
    onSuccess();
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
          <label htmlFor="wallet-send-token" className="block text-sm text-text-secondary mb-1">
            Token
          </label>
          <select
            id="wallet-send-token"
            value={tokenMint}
            onChange={e => setTokenMint(e.target.value)}
            className="w-full px-3 py-2 bg-background border border-border rounded-lg text-text-primary"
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
          <label htmlFor="wallet-send-recipient" className="block text-sm text-text-secondary mb-1">
            Recipient Address
          </label>
          <input
            id="wallet-send-recipient"
            type="text"
            value={recipient}
            onChange={e => setRecipient(e.target.value)}
            placeholder="Solana address..."
            className="w-full px-3 py-2 bg-background border border-border rounded-lg font-mono text-sm text-text-primary"
          />
        </div>

        {/* Amount */}
        <div>
          <label htmlFor="wallet-send-amount" className="block text-sm text-text-secondary mb-1">
            Amount
          </label>
          <input
            id="wallet-send-amount"
            type="number"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="0.0"
            step="0.000001"
            className="w-full px-3 py-2 bg-background border border-border rounded-lg text-text-primary"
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
      <div className="bg-background border border-border rounded-lg p-4">
        <h4 className="font-medium text-text-primary mb-3">Transaction Info</h4>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-text-secondary">From</span>
            <CopyableKey value={wallet.publicKey} first={6} last={4} />
          </div>
          <div className="flex justify-between">
            <span className="text-text-secondary">Available</span>
            <span className="text-text-primary">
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
