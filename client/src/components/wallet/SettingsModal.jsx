import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Eye, EyeOff, Settings } from 'lucide-react';
import { API_BASE } from './walletUtils';
import { CopyButton, LoadError, Modal, Spinner } from '../ui';
import { apiJson } from '../../utils/api';

// Settings Modal
const SettingsModal = ({ onClose, onSuccess }) => {
  const [_settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);

  // Form state - track whether user has modified each field
  const [heliusApiKey, setHeliusApiKey] = useState('');
  const [jupiterApiKey, setJupiterApiKey] = useState('');
  const [rpcUrl, setRpcUrl] = useState('');
  const [showHelius, setShowHelius] = useState(false);
  const [showJupiter, setShowJupiter] = useState(false);

  const fetchSettings = async () => {
    const data = await apiJson(`${API_BASE}/settings`).catch(err => {
      setLoadError(err);
      return null;
    });
    if (data) {
      setLoadError(null);
      setSettings(data.settings);
      // Load actual values into inputs
      setHeliusApiKey(data.settings.heliusApiKey || '');
      setJupiterApiKey(data.settings.jupiterApiKey || '');
      setRpcUrl(data.settings.rpcUrl || '');
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchSettings();
  }, []);

  const handleSave = async () => {
    setSaving(true);

    const payload = {
      heliusApiKey: heliusApiKey || null,
      jupiterApiKey: jupiterApiKey || null,
      rpcUrl: rpcUrl || null,
    };

    const saved = await apiJson(`${API_BASE}/settings`, {
      method: 'POST',
      body: payload,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!saved) return;
    toast.success('Settings saved');
    onSuccess();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Wallet Settings"
      icon={<Settings className="w-5 h-5 text-primary" />}
      testId="wallet-settings-modal"
      footer={
        <>
          <button onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || loading || Boolean(loadError)}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50"
          >
            {saving ? (
              <>
                <Spinner size={16} inline />
                Saving...
              </>
            ) : (
              'Save Settings'
            )}
          </button>
        </>
      }
    >
      {loadError ? (
        <LoadError
          title="Could not load wallet settings"
          error={loadError}
          onRetry={fetchSettings}
          compact
        />
      ) : loading ? (
        <div className="p-4 text-center text-text-secondary">
          <Spinner size={24} inline className="mb-2" />
          <p>Loading settings...</p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Helius API Key */}
          <div>
            <label
              htmlFor="wallet-helius-key"
              className="block text-sm font-medium text-text-primary mb-1"
            >
              Helius API Key
              <span className="ml-2 text-xs text-text-secondary">(Optional)</span>
            </label>
            <p className="text-xs text-text-secondary mb-2">
              For reliable Solana RPC access. Get a free key at{' '}
              <a
                href="https://helius.dev"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                helius.dev
              </a>
            </p>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="wallet-helius-key"
                  type={showHelius ? 'text' : 'password'}
                  value={heliusApiKey}
                  onChange={e => setHeliusApiKey(e.target.value)}
                  placeholder="Enter Helius API key"
                  className="w-full px-3 py-2 pr-10 bg-background border border-border rounded-lg text-text-primary font-mono text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowHelius(!showHelius)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-primary"
                >
                  {showHelius ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {heliusApiKey && <CopyButton text={heliusApiKey} />}
            </div>
          </div>

          {/* Jupiter API Key */}
          <div>
            <label
              htmlFor="wallet-jupiter-key"
              className="block text-sm font-medium text-text-primary mb-1"
            >
              Jupiter API Key
              <span className="ml-2 text-xs text-warning">(Required for token buying)</span>
            </label>
            <p className="text-xs text-text-secondary mb-2">
              Required for token swaps. Get a key at{' '}
              <a
                href="https://portal.jup.ag"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                portal.jup.ag
              </a>
            </p>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="wallet-jupiter-key"
                  type={showJupiter ? 'text' : 'password'}
                  value={jupiterApiKey}
                  onChange={e => setJupiterApiKey(e.target.value)}
                  placeholder="Enter Jupiter API key"
                  className="w-full px-3 py-2 pr-10 bg-background border border-border rounded-lg text-text-primary font-mono text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowJupiter(!showJupiter)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-primary"
                >
                  {showJupiter ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {jupiterApiKey && <CopyButton text={jupiterApiKey} />}
            </div>
          </div>

          {/* Custom RPC URL */}
          <div>
            <label
              htmlFor="wallet-rpc-url"
              className="block text-sm font-medium text-text-primary mb-1"
            >
              Custom RPC URL
              <span className="ml-2 text-xs text-text-secondary">(Optional)</span>
            </label>
            <p className="text-xs text-text-secondary mb-2">
              Override default RPC. Leave empty to use Helius (if configured) or public mainnet.
            </p>
            <input
              id="wallet-rpc-url"
              type="text"
              value={rpcUrl}
              onChange={e => setRpcUrl(e.target.value)}
              placeholder="https://api.mainnet-beta.solana.com"
              className="w-full px-3 py-2 bg-background border border-border rounded-lg text-text-primary font-mono text-sm"
            />
          </div>

          {/* Info Box */}
          <div className="p-3 bg-background border border-border rounded-lg">
            <p className="text-xs text-text-secondary">
              <strong>Note:</strong> API keys are encrypted and stored locally. Changes take effect
              immediately.
            </p>
          </div>
        </div>
      )}
    </Modal>
  );
};

export default SettingsModal;
