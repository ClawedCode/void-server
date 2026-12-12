import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { API_BASE, truncateKey } from './walletUtils';
import { LoadError, Modal } from '../ui';
import { apiJson } from '../../utils/api';

// Derive More Addresses Modal
const DeriveMoreModal = ({ group, onClose, onSuccess }) => {
  const [addresses, setAddresses] = useState([]);
  const [selectedIndices, setSelectedIndices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const load = useCallback(async () => {
    const data = await apiJson(`${API_BASE}/${group.id}/derive-more`, {
      method: 'POST',
      body: { count: 20 },
      requireSuccess: true,
    }).catch(err => {
      setLoadError(err);
      return null;
    });
    setLoading(false);
    if (data) {
      setLoadError(null);
      setAddresses(data.wallets);
    }
  }, [group.id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleImport = async () => {
    if (selectedIndices.length === 0) return;

    setLoading(true);
    const data = await apiJson(`${API_BASE}/${group.id}/import-addresses`, {
      method: 'POST',
      body: { accountIndices: selectedIndices, baseName: group.name },
      requireSuccess: true,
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

  const availableAddresses = addresses.filter(a => !a.alreadyImported);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Add Addresses - ${group.name}`}
      testId="derive-more-modal"
      footer={
        <>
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
        </>
      }
    >
      {loadError ? (
        <LoadError title="Could not derive addresses" error={loadError} onRetry={load} compact />
      ) : loading ? (
        <div className="text-center text-text-secondary py-8">Loading addresses...</div>
      ) : (
        <>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm text-text-secondary">
              {availableAddresses.length} available, {addresses.length - availableAddresses.length}{' '}
              already imported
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
                    {addr.alreadyImported && <span className="ml-2 text-success">✓ Imported</span>}
                  </div>
                </div>
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
};

export default DeriveMoreModal;
