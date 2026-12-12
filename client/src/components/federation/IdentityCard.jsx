import { Check, Copy, Edit2, RefreshCw, Server, Shield } from 'lucide-react';
import { copyText } from '../../utils/clipboard';
import FederationCard from './FederationCard';
import StatusBadge from './StatusBadge';

// This server's identity, display name, crypto self-test and connection info
const IdentityCard = ({
  manifest,
  status,
  editingName,
  setEditingName,
  nameInput,
  setNameInput,
  saveCustomName,
  cryptoTest,
  testCrypto,
}) => {
  const copyToClipboard = text => copyText(text);

  return (
    <FederationCard title="Server Identity" icon={Server}>
      <div className="space-y-3">
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-void-fg-muted text-sm">Server ID</span>
            <button
              onClick={() => copyToClipboard(manifest?.serverId)}
              className="p-1 hover:bg-void-bg-tertiary rounded"
              title="Copy Server ID"
            >
              <Copy className="w-3 h-3 text-void-fg-muted" />
            </button>
          </div>
          <code className="block text-void-fg-primary font-mono text-sm bg-void-bg-primary px-2 py-1 rounded border border-void-border">
            {manifest?.serverId}
          </code>
        </div>
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-void-fg-muted text-sm">Display Name</span>
            {!editingName && (
              <button
                onClick={() => {
                  setNameInput(manifest?.customName || '');
                  setEditingName(true);
                }}
                className="p-1 hover:bg-void-bg-tertiary rounded"
                title="Edit display name"
              >
                <Edit2 className="w-3 h-3 text-void-fg-muted" />
              </button>
            )}
          </div>
          {editingName ? (
            <div className="flex gap-1">
              <input
                type="text"
                aria-label="Display name"
                value={nameInput}
                onChange={e => setNameInput(e.target.value)}
                placeholder={manifest?.serverId}
                maxLength={64}
                className="flex-1 px-2 py-1 bg-void-bg-primary border border-void-border rounded text-sm text-void-fg-primary placeholder:text-void-fg-muted focus:outline-none focus:border-void-accent font-mono"
                autoFocus
                onKeyDown={e => {
                  if (e.key === 'Enter') saveCustomName();
                  if (e.key === 'Escape') setEditingName(false);
                }}
              />
              <button
                onClick={saveCustomName}
                className="px-2 py-1 bg-void-accent/10 hover:bg-void-accent/20 text-void-accent rounded text-xs"
              >
                <Check className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <code className="block text-void-fg-primary font-mono text-sm bg-void-bg-primary px-2 py-1 rounded border border-void-border">
              {manifest?.customName || <span className="text-void-fg-muted italic">Not set</span>}
            </code>
          )}
        </div>
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-void-fg-muted text-sm">Public Key</span>
            <button
              onClick={() => copyToClipboard(manifest?.publicKey)}
              className="p-1 hover:bg-void-bg-tertiary rounded"
              title="Copy Public Key"
            >
              <Copy className="w-3 h-3 text-void-fg-muted" />
            </button>
          </div>
          <code className="block text-void-fg-primary font-mono text-xs bg-void-bg-primary px-2 py-1 rounded border border-void-border break-all">
            {manifest?.publicKey}
          </code>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-void-fg-muted text-sm">Version</span>
          <span className="text-void-fg-primary text-sm">{manifest?.version}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-void-fg-muted text-sm">Capabilities</span>
          <div className="flex gap-1 flex-wrap justify-end">
            {manifest?.capabilities?.map(cap => (
              <StatusBadge key={cap} status="connected" label={cap} />
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-void-fg-muted text-sm">Uptime</span>
          <span className="text-void-fg-primary text-sm">
            {Math.floor(status?.uptime / 60)} min
          </span>
        </div>
        {/* Crypto Test Section */}
        <div className="pt-3 border-t border-void-border space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-void-fg-muted text-sm">Cryptography</span>
            <button
              onClick={testCrypto}
              disabled={cryptoTest?.loading}
              className="flex items-center gap-1.5 px-2 py-1 text-xs bg-void-bg-tertiary hover:bg-void-bg-elevated rounded border border-void-border transition-colors disabled:opacity-50"
            >
              {cryptoTest?.loading ? (
                <RefreshCw className="w-3 h-3 animate-spin" />
              ) : (
                <Shield className="w-3 h-3" />
              )}
              Run Test
            </button>
          </div>
          {cryptoTest?.results && (
            <div className="bg-void-bg-primary rounded border border-void-border p-2 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-void-fg-muted">TweetNaCl Box (encrypt/decrypt)</span>
                <span className={cryptoTest.results.encryption ? 'text-success' : 'text-error'}>
                  {cryptoTest.results.encryption ? '✓ Pass' : '✗ Fail'}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-void-fg-muted">Ed25519 Sign/Verify</span>
                <span className={cryptoTest.results.signing ? 'text-success' : 'text-error'}>
                  {cryptoTest.results.signing ? '✓ Pass' : '✗ Fail'}
                </span>
              </div>
              {cryptoTest.results.error && (
                <div className="text-xs text-error">{cryptoTest.results.error}</div>
              )}
              <div className="text-xs text-void-fg-muted pt-1 border-t border-void-border">
                {cryptoTest.results.allPassed
                  ? 'Secure peer communication ready'
                  : 'Crypto functions not working correctly'}
              </div>
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-void-border">
          <button
            onClick={() => {
              const connectionInfo = JSON.stringify(
                {
                  serverId: manifest?.serverId,
                  publicKey: manifest?.publicKey,
                  endpoint: window.location.origin,
                },
                null,
                2
              );
              copyToClipboard(connectionInfo);
            }}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm bg-void-accent/10 hover:bg-void-accent/20 text-void-accent rounded-lg transition-colors"
          >
            <Copy className="w-4 h-4" />
            Copy Connection Info
          </button>
        </div>
      </div>
    </FederationCard>
  );
};

export default IdentityCard;
