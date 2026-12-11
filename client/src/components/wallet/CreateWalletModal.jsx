import { useState } from 'react';
import toast from 'react-hot-toast';
import { Eye, EyeOff } from 'lucide-react';
import { API_BASE, truncateKey } from './walletUtils';

// Create Wallet Modal
const CreateWalletModal = ({ onClose, onSuccess }) => {
  const [name, setName] = useState('');
  const [seedPhrase, setSeedPhrase] = useState('');
  const [showSeed, setShowSeed] = useState(false);
  const [previewAddresses, setPreviewAddresses] = useState([]);
  const [selectedIndices, setSelectedIndices] = useState([0]);
  const [loading, setLoading] = useState(false);

  const handlePreview = async () => {
    if (!seedPhrase) return;

    setLoading(true);
    const res = await fetch(`${API_BASE}/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seedPhrase, count: 10 }),
    });
    const data = await res.json();
    setLoading(false);

    if (data.success) {
      setPreviewAddresses(data.addresses);
      setSelectedIndices([0]);
    } else {
      toast.error('Invalid seed phrase');
    }
  };

  const handleCreate = async () => {
    if (!name || !seedPhrase || selectedIndices.length === 0) {
      toast.error('Name, seed phrase, and at least one address required');
      return;
    }

    setLoading(true);
    const res = await fetch(`${API_BASE}/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        seedPhrase,
        accountIndices: selectedIndices,
      }),
    });
    const data = await res.json();
    setLoading(false);

    if (data.success) {
      toast.success(`Imported ${data.addresses.length} address(es)`);
      onSuccess();
    } else {
      toast.error(data.error);
    }
  };

  const toggleIndex = idx => {
    setSelectedIndices(prev =>
      prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  };

  return (
    <div
      className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="p-4 border-b border-[var(--color-border)] flex items-center justify-between">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">Import Wallet</h2>
          <button
            onClick={onClose}
            className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] text-xl"
          >
            ×
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Name */}
          <div>
            <label className="block text-sm text-[var(--color-text-secondary)] mb-1">
              Wallet Name
            </label>
            <input
              type="text"
              name="name"
              data-testid="wallet-name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="My Wallet"
              className="w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-[var(--color-text-primary)]"
            />
          </div>

          {/* Seed Phrase */}
          <div>
            <label className="block text-sm text-[var(--color-text-secondary)] mb-1">
              Seed Phrase or Private Key
            </label>
            <div className="relative">
              <textarea
                value={seedPhrase}
                onChange={e => setSeedPhrase(e.target.value)}
                placeholder="Enter 12/24 word seed phrase or base58 private key..."
                rows={3}
                className={`w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg resize-none text-[var(--color-text-primary)] ${
                  showSeed ? '' : 'text-security-disc'
                }`}
                style={!showSeed ? { WebkitTextSecurity: 'disc' } : {}}
              />
              <button
                onClick={() => setShowSeed(!showSeed)}
                className="absolute right-2 top-2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              >
                {showSeed ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Preview Button */}
          <button
            onClick={handlePreview}
            disabled={loading || !seedPhrase}
            className="btn btn-secondary w-full disabled:opacity-50"
          >
            {loading ? 'Loading...' : 'Preview Addresses'}
          </button>

          {/* Address Selection */}
          {previewAddresses.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm text-[var(--color-text-secondary)]">
                  Select Addresses to Import
                </label>
                <div className="space-x-2 text-xs">
                  <button
                    onClick={() => setSelectedIndices(previewAddresses.map(a => a.accountIndex))}
                    className="text-[var(--color-primary)] hover:underline"
                  >
                    Select All
                  </button>
                  <button
                    onClick={() => setSelectedIndices([])}
                    className="text-[var(--color-primary)] hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1 border border-[var(--color-border)] rounded-lg">
                {previewAddresses.map(addr => (
                  <label
                    key={addr.accountIndex}
                    className={`flex items-center gap-3 p-2 cursor-pointer hover:bg-[var(--color-primary)]/10 ${
                      selectedIndices.includes(addr.accountIndex)
                        ? 'bg-[var(--color-primary)]/20'
                        : ''
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedIndices.includes(addr.accountIndex)}
                      onChange={() => toggleIndex(addr.accountIndex)}
                      className="w-4 h-4 accent-[var(--color-primary)]"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-mono text-[var(--color-text-primary)]">
                        {truncateKey(addr.publicKey, 12, 8)}
                      </div>
                      <div className="text-xs text-[var(--color-text-secondary)]">
                        #{addr.accountIndex} - {addr.derivationPath}
                      </div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-[var(--color-border)] flex justify-end gap-2">
          <button onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={handleCreate}
            disabled={loading || !name || !seedPhrase || selectedIndices.length === 0}
            className="btn btn-primary disabled:opacity-50"
          >
            Import {selectedIndices.length > 0 ? `(${selectedIndices.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CreateWalletModal;
