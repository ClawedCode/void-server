import { useState } from 'react';
import toast from 'react-hot-toast';
import { Eye, EyeOff } from 'lucide-react';
import { API_BASE, truncateKey } from './walletUtils';
import { Modal } from '../ui';
import { apiJson } from '../../utils/api';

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
    // The server cannot derive from an invalid phrase; a network failure says so instead
    const data = await apiJson(`${API_BASE}/derive`, {
      method: 'POST',
      body: { seedPhrase, count: 10 },
    }).catch(err => {
      toast.error(err.status ? 'Invalid seed phrase' : err.message);
      return null;
    });
    setLoading(false);
    if (!data) return;
    setPreviewAddresses(data.addresses);
    setSelectedIndices([0]);
  };

  const handleCreate = async () => {
    if (!name || !seedPhrase || selectedIndices.length === 0) {
      toast.error('Name, seed phrase, and at least one address required');
      return;
    }

    setLoading(true);
    const data = await apiJson(`${API_BASE}/create`, {
      method: 'POST',
      body: { name, seedPhrase, accountIndices: selectedIndices },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setLoading(false);
    if (!data) return;
    toast.success(`Imported ${data.addresses.length} address(es)`);
    onSuccess();
  };

  const toggleIndex = idx => {
    setSelectedIndices(prev =>
      prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Import Wallet"
      testId="create-wallet-modal"
      footer={
        <>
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
        </>
      }
    >
      <div className="space-y-4">
        {/* Name */}
        <div>
          <label htmlFor="wallet-create-name" className="block text-sm text-text-secondary mb-1">
            Wallet Name
          </label>
          <input
            id="wallet-create-name"
            type="text"
            name="name"
            data-testid="wallet-name"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="My Wallet"
            className="w-full px-3 py-2 bg-background border border-border rounded-lg text-text-primary"
          />
        </div>

        {/* Seed Phrase */}
        <div>
          <label htmlFor="wallet-import-secret" className="block text-sm text-text-secondary mb-1">
            Seed Phrase or Private Key
          </label>
          <div className="relative">
            <textarea
              id="wallet-import-secret"
              value={seedPhrase}
              onChange={e => setSeedPhrase(e.target.value)}
              placeholder="Enter 12/24 word seed phrase or base58 private key..."
              rows={3}
              className={`w-full px-3 py-2 bg-background border border-border rounded-lg resize-none text-text-primary ${
                showSeed ? '' : 'text-security-disc'
              }`}
              style={!showSeed ? { WebkitTextSecurity: 'disc' } : {}}
            />
            <button
              onClick={() => setShowSeed(!showSeed)}
              className="absolute right-2 top-2 text-text-secondary hover:text-text-primary"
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
              <span id="wallet-import-addresses" className="text-sm text-text-secondary">
                Select Addresses to Import
              </span>
              <div className="space-x-2 text-xs">
                <button
                  onClick={() => setSelectedIndices(previewAddresses.map(a => a.accountIndex))}
                  className="text-primary hover:underline"
                >
                  Select All
                </button>
                <button
                  onClick={() => setSelectedIndices([])}
                  className="text-primary hover:underline"
                >
                  Clear
                </button>
              </div>
            </div>
            <div
              role="group"
              aria-labelledby="wallet-import-addresses"
              className="max-h-48 overflow-y-auto space-y-1 border border-border rounded-lg"
            >
              {previewAddresses.map(addr => (
                <label
                  key={addr.accountIndex}
                  className={`flex items-center gap-3 p-2 cursor-pointer hover:bg-primary/10 ${
                    selectedIndices.includes(addr.accountIndex) ? 'bg-primary/20' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selectedIndices.includes(addr.accountIndex)}
                    onChange={() => toggleIndex(addr.accountIndex)}
                    className="w-4 h-4 accent-primary"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-mono text-text-primary">
                      {truncateKey(addr.publicKey, 12, 8)}
                    </div>
                    <div className="text-xs text-text-secondary">
                      #{addr.accountIndex} - {addr.derivationPath}
                    </div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default CreateWalletModal;
