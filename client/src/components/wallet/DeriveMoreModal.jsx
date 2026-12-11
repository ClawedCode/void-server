import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { API_BASE, truncateKey } from './walletUtils';

// Derive More Addresses Modal
const DeriveMoreModal = ({ group, onClose, onSuccess }) => {
  const [addresses, setAddresses] = useState([]);
  const [selectedIndices, setSelectedIndices] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      const res = await fetch(`${API_BASE}/${group.id}/derive-more`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 20 }),
      });
      const data = await res.json();
      setLoading(false);

      if (data.success) {
        setAddresses(data.wallets);
      }
    };
    load();
  }, [group.id]);

  const handleImport = async () => {
    if (selectedIndices.length === 0) return;

    setLoading(true);
    const res = await fetch(`${API_BASE}/${group.id}/import-addresses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountIndices: selectedIndices,
        baseName: group.name,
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

  const availableAddresses = addresses.filter(a => !a.alreadyImported);

  return (
    <div
      className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-surface rounded-lg border border-border w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="p-4 border-b border-border flex items-center justify-between">
          <h2 className="text-lg font-semibold text-text-primary">Add Addresses - {group.name}</h2>
          <button onClick={onClose} className="text-text-secondary hover:text-text-primary text-xl">
            ×
          </button>
        </div>

        <div className="p-4">
          {loading ? (
            <div className="text-center text-text-secondary py-8">Loading addresses...</div>
          ) : (
            <>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm text-text-secondary">
                  {availableAddresses.length} available,{' '}
                  {addresses.length - availableAddresses.length} already imported
                </span>
                <button
                  onClick={() => setSelectedIndices(availableAddresses.map(a => a.accountIndex))}
                  className="text-xs text-primary hover:underline"
                >
                  Select All New
                </button>
              </div>
              <div className="max-h-64 overflow-y-auto border border-border rounded-lg">
                {addresses.map(addr => (
                  <label
                    key={addr.accountIndex}
                    className={`flex items-center gap-3 p-2 ${
                      addr.alreadyImported
                        ? 'opacity-50 cursor-not-allowed bg-surface'
                        : `cursor-pointer hover:bg-primary/10 ${
                            selectedIndices.includes(addr.accountIndex) ? 'bg-primary/20' : ''
                          }`
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedIndices.includes(addr.accountIndex)}
                      onChange={() => !addr.alreadyImported && toggleIndex(addr.accountIndex)}
                      disabled={addr.alreadyImported}
                      className="w-4 h-4 accent-primary"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-mono text-text-primary">
                        {truncateKey(addr.publicKey, 12, 8)}
                      </div>
                      <div className="text-xs text-text-secondary">
                        #{addr.accountIndex}
                        {addr.alreadyImported && (
                          <span className="ml-2 text-success">✓ Imported</span>
                        )}
                      </div>
                    </div>
                  </label>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="p-4 border-t border-border flex justify-end gap-2">
          <button onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={handleImport}
            disabled={loading || selectedIndices.length === 0}
            className="btn btn-primary disabled:opacity-50"
          >
            Import {selectedIndices.length > 0 ? `(${selectedIndices.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
};

export default DeriveMoreModal;
