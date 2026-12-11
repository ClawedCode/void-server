import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw, Eye, EyeOff, Settings } from 'lucide-react';
import { API_BASE } from './walletUtils';
import { CopyButton } from './CopyableKey';

// Settings Modal
const SettingsModal = ({ onClose, onSuccess }) => {
  const [_settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Form state - track whether user has modified each field
  const [heliusApiKey, setHeliusApiKey] = useState('');
  const [jupiterApiKey, setJupiterApiKey] = useState('');
  const [rpcUrl, setRpcUrl] = useState('');
  const [showHelius, setShowHelius] = useState(false);
  const [showJupiter, setShowJupiter] = useState(false);

  useEffect(() => {
    const fetchSettings = async () => {
      const res = await fetch(`${API_BASE}/settings`);
      const data = await res.json();
      if (data.success) {
        setSettings(data.settings);
        // Load actual values into inputs
        setHeliusApiKey(data.settings.heliusApiKey || '');
        setJupiterApiKey(data.settings.jupiterApiKey || '');
        setRpcUrl(data.settings.rpcUrl || '');
      }
      setLoading(false);
    };
    fetchSettings();
  }, []);

  const handleSave = async () => {
    setSaving(true);

    const payload = {
      heliusApiKey: heliusApiKey || null,
      jupiterApiKey: jupiterApiKey || null,
      rpcUrl: rpcUrl || null,
    };

    const res = await fetch(`${API_BASE}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    setSaving(false);

    if (data.success) {
      toast.success('Settings saved');
      onSuccess();
    } else {
      toast.error(data.error || 'Failed to save settings');
    }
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
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)] flex items-center gap-2">
            <Settings className="w-5 h-5 text-[var(--color-primary)]" />
            Wallet Settings
          </h2>
          <button
            onClick={onClose}
            className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] text-xl"
          >
            ×
          </button>
        </div>

        {loading ? (
          <div className="p-8 text-center text-[var(--color-text-secondary)]">
            <RefreshCw className="w-6 h-6 mx-auto mb-2 animate-spin" />
            Loading settings...
          </div>
        ) : (
          <div className="p-4 space-y-6">
            {/* Helius API Key */}
            <div>
              <label className="block text-sm font-medium text-[var(--color-text-primary)] mb-1">
                Helius API Key
                <span className="ml-2 text-xs text-[var(--color-text-secondary)]">(Optional)</span>
              </label>
              <p className="text-xs text-[var(--color-text-secondary)] mb-2">
                For reliable Solana RPC access. Get a free key at{' '}
                <a
                  href="https://helius.dev"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[var(--color-primary)] hover:underline"
                >
                  helius.dev
                </a>
              </p>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    type={showHelius ? 'text' : 'password'}
                    value={heliusApiKey}
                    onChange={e => setHeliusApiKey(e.target.value)}
                    placeholder="Enter Helius API key"
                    className="w-full px-3 py-2 pr-10 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-[var(--color-text-primary)] font-mono text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowHelius(!showHelius)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                  >
                    {showHelius ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {heliusApiKey && <CopyButton text={heliusApiKey} />}
              </div>
            </div>

            {/* Jupiter API Key */}
            <div>
              <label className="block text-sm font-medium text-[var(--color-text-primary)] mb-1">
                Jupiter API Key
                <span className="ml-2 text-xs text-warning">(Required for token buying)</span>
              </label>
              <p className="text-xs text-[var(--color-text-secondary)] mb-2">
                Required for token swaps. Get a key at{' '}
                <a
                  href="https://portal.jup.ag"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[var(--color-primary)] hover:underline"
                >
                  portal.jup.ag
                </a>
              </p>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    type={showJupiter ? 'text' : 'password'}
                    value={jupiterApiKey}
                    onChange={e => setJupiterApiKey(e.target.value)}
                    placeholder="Enter Jupiter API key"
                    className="w-full px-3 py-2 pr-10 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-[var(--color-text-primary)] font-mono text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowJupiter(!showJupiter)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                  >
                    {showJupiter ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {jupiterApiKey && <CopyButton text={jupiterApiKey} />}
              </div>
            </div>

            {/* Custom RPC URL */}
            <div>
              <label className="block text-sm font-medium text-[var(--color-text-primary)] mb-1">
                Custom RPC URL
                <span className="ml-2 text-xs text-[var(--color-text-secondary)]">(Optional)</span>
              </label>
              <p className="text-xs text-[var(--color-text-secondary)] mb-2">
                Override default RPC. Leave empty to use Helius (if configured) or public mainnet.
              </p>
              <input
                type="text"
                value={rpcUrl}
                onChange={e => setRpcUrl(e.target.value)}
                placeholder="https://api.mainnet-beta.solana.com"
                className="w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg text-[var(--color-text-primary)] font-mono text-sm"
              />
            </div>

            {/* Info Box */}
            <div className="p-3 bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg">
              <p className="text-xs text-[var(--color-text-secondary)]">
                <strong>Note:</strong> API keys are encrypted and stored locally. Changes take
                effect immediately.
              </p>
            </div>
          </div>
        )}

        <div className="p-4 border-t border-[var(--color-border)] flex justify-end gap-2">
          <button onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || loading}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50"
          >
            {saving ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Saving...
              </>
            ) : (
              'Save Settings'
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SettingsModal;
