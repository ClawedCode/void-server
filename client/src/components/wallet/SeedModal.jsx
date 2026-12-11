import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Copy, Eye, EyeOff } from 'lucide-react';
import { API_BASE } from './walletUtils';

// Seed Phrase Modal
const SeedModal = ({ group, onClose }) => {
  const [seedPhrase, setSeedPhrase] = useState(null);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const fetchSeed = async () => {
      const res = await fetch(`${API_BASE}/${group.id}/seed`);
      const data = await res.json();
      if (data.success) {
        setSeedPhrase(data.seedPhrase);
      } else {
        toast.error(data.error);
        onClose();
      }
      setLoading(false);
    };
    fetchSeed();
  }, [group.id, onClose]);

  const handleCopy = () => {
    navigator.clipboard.writeText(seedPhrase);
    toast.success('Seed phrase copied');
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] w-full max-w-md"
        onClick={e => e.stopPropagation()}
      >
        <div className="p-4 border-b border-[var(--color-border)] flex items-center justify-between">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">
            Seed Phrase - {group.name}
          </h2>
          <button
            onClick={onClose}
            className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] text-xl"
          >
            ×
          </button>
        </div>

        <div className="p-4">
          {loading ? (
            <div className="text-center text-[var(--color-text-secondary)] py-8">Loading...</div>
          ) : (
            <>
              <div className="mb-4 p-3 bg-warning/10 border border-warning/30 rounded-lg">
                <p className="text-sm text-warning">
                  Keep your seed phrase private. Anyone with access can control your wallet.
                </p>
              </div>

              <div className="relative">
                <div
                  className={`p-4 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg font-mono text-sm leading-relaxed ${
                    visible ? 'text-[var(--color-text-primary)]' : 'blur-md select-none'
                  }`}
                >
                  {seedPhrase}
                </div>

                {!visible && (
                  <button
                    onClick={() => setVisible(true)}
                    className="absolute inset-0 flex items-center justify-center gap-2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                  >
                    <Eye className="w-5 h-5" />
                    Click to reveal
                  </button>
                )}
              </div>

              {visible && (
                <div className="mt-4 flex gap-2">
                  <button
                    onClick={handleCopy}
                    className="btn btn-secondary flex-1 flex items-center justify-center gap-2"
                  >
                    <Copy className="w-4 h-4" />
                    Copy
                  </button>
                  <button
                    onClick={() => setVisible(false)}
                    className="btn btn-secondary flex-1 flex items-center justify-center gap-2"
                  >
                    <EyeOff className="w-4 h-4" />
                    Hide
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="p-4 border-t border-[var(--color-border)] flex justify-end">
          <button onClick={onClose} className="btn btn-secondary">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default SeedModal;
