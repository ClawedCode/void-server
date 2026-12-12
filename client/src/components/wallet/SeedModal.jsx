import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Copy, Eye, EyeOff } from 'lucide-react';
import { API_BASE } from './walletUtils';
import { copyText } from '../../utils/clipboard';
import { Modal } from '../ui';
import { apiJson } from '../../utils/api';

// Seed Phrase Modal
const SeedModal = ({ group, onClose }) => {
  const [seedPhrase, setSeedPhrase] = useState(null);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const fetchSeed = async () => {
      const data = await apiJson(`${API_BASE}/${group.id}/seed`, { requireSuccess: true }).catch(
        err => {
          toast.error(err.message);
          onClose();
          return null;
        }
      );
      if (data) setSeedPhrase(data.seedPhrase);
      setLoading(false);
    };
    fetchSeed();
  }, [group.id, onClose]);

  const handleCopy = () => copyText(seedPhrase, { success: 'Seed phrase copied' });

  return (
    <Modal
      open
      onClose={onClose}
      title={`Seed Phrase - ${group.name}`}
      size="narrow"
      testId="seed-modal"
      footer={
        <button onClick={onClose} className="btn btn-secondary">
          Close
        </button>
      }
    >
      {loading ? (
        <div className="text-center text-text-secondary py-8">Loading...</div>
      ) : (
        <>
          <div className="mb-4 p-3 bg-warning/10 border border-warning/30 rounded-lg">
            <p className="text-sm text-warning">
              Keep your seed phrase private. Anyone with access can control your wallet.
            </p>
          </div>

          <div className="relative">
            <div
              className={`p-4 bg-background border border-border rounded-lg font-mono text-sm leading-relaxed ${
                visible ? 'text-text-primary' : 'blur-md select-none'
              }`}
            >
              {seedPhrase}
            </div>

            {!visible && (
              <button
                onClick={() => setVisible(true)}
                className="absolute inset-0 flex items-center justify-center gap-2 text-text-secondary hover:text-text-primary"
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
    </Modal>
  );
};

export default SeedModal;
