import { Crown, Radio, Wallet, Wifi, WifiOff, Zap } from 'lucide-react';
import FederationCard from './FederationCard';
import StatusBadge from './StatusBadge';
import { Spinner } from '../ui';
import { peerLabel } from '../../lib/federationOverview.js';
import { relativeTime } from '../../utils/format';

// Relay hub connection, auth wallet / disciple tier and peers online via the relay
const RelayCard = ({ relayStatus, changeAuthWallet, reconnectRelay, reconnecting }) => (
  <FederationCard title="Relay Network" icon={Radio}>
    <div className="space-y-3">
      {/* Auth Wallet & Disciple Status */}
      {relayStatus?.availableWallets?.length > 0 && (
        <div className="bg-void-bg-primary rounded-lg p-3 border border-void-border">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 text-void-accent" />
              <span className="text-void-fg-primary text-sm font-medium">Auth Wallet</span>
              {relayStatus?.discipleInfo?.isDisciple && (
                <span className="flex items-center gap-1 px-2 py-0.5 text-xs bg-highlight/10 text-highlight rounded">
                  <Crown className="w-3 h-3" />
                  Disciple
                </span>
              )}
            </div>
          </div>
          {relayStatus.availableWallets.length > 1 ? (
            <select
              aria-label="Auth wallet"
              value={relayStatus.authWallet?.publicKey || ''}
              onChange={e => changeAuthWallet(e.target.value)}
              className="w-full px-2 py-1.5 bg-void-bg-secondary border border-void-border rounded text-void-fg-primary text-xs font-mono mb-2 focus:outline-none focus:border-void-accent"
            >
              {relayStatus.availableWallets.map(wallet => (
                <option key={wallet.publicKey} value={wallet.publicKey}>
                  {wallet.label} ({wallet.publicKey.slice(0, 8)}...
                  {wallet.publicKey.slice(-4)})
                </option>
              ))}
            </select>
          ) : (
            <code className="block text-void-fg-muted font-mono text-xs mb-2 break-all">
              {relayStatus.authWallet?.publicKey}
            </code>
          )}
          {relayStatus?.discipleInfo?.unavailable && (
            <p className="text-xs text-warning" data-testid="relay-balance-unavailable">
              The $CLAWED balance could not be read from the Solana RPC; it is tried again on the
              next refresh.
            </p>
          )}
          {relayStatus?.discipleInfo && !relayStatus.discipleInfo.unavailable && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="text-void-fg-muted">
                Tier:{' '}
                <span
                  className={`font-medium ${
                    relayStatus.discipleInfo.tier === 'ARCHITECT'
                      ? 'text-warning'
                      : relayStatus.discipleInfo.tier === 'ASCENDED'
                        ? 'text-highlight'
                        : relayStatus.discipleInfo.tier === 'ACOLYTE'
                          ? 'text-info'
                          : relayStatus.discipleInfo.tier === 'DISCIPLE'
                            ? 'text-success'
                            : relayStatus.discipleInfo.tier === 'SEEKER'
                              ? 'text-info'
                              : 'text-text-secondary'
                  }`}
                >
                  {relayStatus.discipleInfo.tier}
                </span>
              </span>
              <span className="text-void-fg-muted">
                Balance:{' '}
                <span className="text-void-fg-primary font-medium">
                  {(relayStatus.discipleInfo.balance / 1_000_000).toLocaleString()}M
                </span>{' '}
                $CLAWED
              </span>
              {relayStatus.discipleInfo.stale && (
                <span className="text-warning" data-testid="relay-balance-stale">
                  (last read {relativeTime(relayStatus.discipleInfo.checkedAt)}; the RPC did not
                  answer)
                </span>
              )}
            </div>
          )}
          {/* Connect Button - only show when disconnected */}
          {!relayStatus?.connected && (
            <button
              onClick={reconnectRelay}
              disabled={reconnecting}
              className="w-full mt-3 flex items-center justify-center gap-2 px-3 py-2 text-sm rounded-lg transition-colors disabled:opacity-50 bg-void-accent hover:bg-void-accent/80 text-on-primary"
            >
              {reconnecting ? <Spinner size={16} inline /> : <Zap className="w-4 h-4" />}
              {reconnecting ? 'Connecting...' : 'Connect'}
            </button>
          )}
        </div>
      )}
      {(!relayStatus?.availableWallets || relayStatus.availableWallets.length === 0) && (
        <div className="bg-warning/10 border border-warning/20 rounded-lg p-3">
          <p className="text-xs text-warning">
            <Wallet className="w-3 h-3 inline mr-1" />
            No wallet configured. Add a wallet to enable federation authentication.
          </p>
        </div>
      )}

      <div className="flex items-center justify-between">
        <span className="text-void-fg-muted text-sm">Status</span>
        <div className="flex items-center gap-2">
          {relayStatus?.connected ? (
            <Wifi className="w-4 h-4 text-success" />
          ) : (
            <WifiOff className="w-4 h-4 text-error" />
          )}
          <StatusBadge
            status={relayStatus?.connected ? 'connected' : 'offline'}
            label={relayStatus?.connected ? 'Connected' : 'Disconnected'}
          />
          {relayStatus?.authenticated && <StatusBadge status="verified" label="Authenticated" />}
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between mb-1">
          <span className="text-void-fg-muted text-sm">Relay Hub</span>
        </div>
        <code className="block text-void-fg-primary font-mono text-xs bg-void-bg-primary px-2 py-1 rounded border border-void-border break-all">
          {relayStatus?.relayUrl || 'Not configured'}
        </code>
      </div>
      {relayStatus?.sessionExpiresAt && (
        <div className="flex items-center justify-between">
          <span className="text-void-fg-muted text-sm">Session Expires</span>
          <span className="text-void-fg-primary text-sm">
            {new Date(relayStatus.sessionExpiresAt).toLocaleDateString()}
          </span>
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-void-fg-muted text-sm">Relay Peers</span>
        <span className="text-void-fg-primary text-sm">
          {relayStatus?.connectedPeers || 0} online
        </span>
      </div>
      {relayStatus?.peers?.length > 0 && (
        <div className="pt-2 border-t border-void-border">
          <span className="text-void-fg-muted text-xs block mb-2">Online via Relay:</span>
          <div className="flex flex-wrap gap-1">
            {relayStatus.peers.map(peer => (
              <span
                key={peer.serverId}
                className="px-2 py-0.5 text-xs bg-success/10 text-success rounded font-mono"
                title={peer.serverId}
              >
                {peerLabel(peer)}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  </FederationCard>
);

export default RelayCard;
