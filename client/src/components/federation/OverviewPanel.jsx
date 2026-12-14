import { useCallback, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Coins,
  Database,
  Network,
  RefreshCw,
  Users,
  Wallet,
} from 'lucide-react';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { EmptyState, LoadError, ProgressBar, Spinner, StatsCard } from '../ui';
import { apiJson } from '../../utils/api';
import { formatBytes, formatDuration, relativeTime } from '../../utils/format';
import {
  ATTENTION_TEXT,
  GATE_LABELS,
  SYNC_REASONS,
  TOKEN_REASONS,
  formatTokens,
  healthTone,
  mirrorResultText,
  percent,
  peerLabel,
  presenceText,
  syncWhen,
  tierProgress,
} from '../../lib/federationOverview.js';
import FederationCard from './FederationCard';
import PeerConstellation from './PeerConstellation';
import StatusBadge from './StatusBadge';

const REFETCH_DEBOUNCE_MS = 1000;
const ago = iso => relativeTime(iso, Date.now(), { short: true }) || 'never';
const linkClass = 'text-void-accent hover:underline';
const TONE_TEXT = {
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
  primary: 'text-void-fg-primary',
};

// A labelled line in a card: label left, value right, wrapping on narrow screens
const Row = ({ label, children, testId }) => (
  <div
    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 text-sm"
    data-testid={testId}
  >
    <span className="text-void-fg-muted">{label}</span>
    <span className="text-void-fg-primary text-right min-w-0 break-words">{children}</span>
  </div>
);

const Unavailable = ({ reason }) => (
  <span className="text-warning text-xs">
    {SYNC_REASONS[reason] || SYNC_REASONS['read-failed']}
  </span>
);

// Relay or DHT connection, uptime and the health of the peers taken together
const NetworkHealthCard = ({ data }) => {
  const { relay, dht, health, self } = data;
  return (
    <FederationCard title="Network health" icon={Activity}>
      <div className="divide-y divide-void-border">
        {relay.enabled ? (
          <Row label="Relay" testId="overview-relay">
            <StatusBadge
              status={relay.connected ? 'connected' : 'offline'}
              label={
                relay.connected
                  ? relay.authenticated
                    ? 'Connected, signed in'
                    : 'Connected'
                  : 'Disconnected'
              }
            />
          </Row>
        ) : (
          <Row label="Network">
            {self.mode === 'dht' ? 'DHT' : 'Not started: no relay or DHT connection'}
          </Row>
        )}
        {relay.enabled && <Row label="On the relay now">{relay.online} servers</Row>}
        {dht && (
          <Row label="DHT routing table">
            {dht.nodeCount} nodes · {dht.isBootstrapped ? 'bootstrapped' : 'not bootstrapped'}
          </Row>
        )}
        <Row label="Peer health">
          <span className="text-success">{health.bands.healthy} healthy</span>
          {' · '}
          <span className="text-warning">{health.bands.degraded} degraded</span>
          {' · '}
          <span className="text-error">{health.bands.failing} failing</span>
        </Row>
        <Row label="Reachable directly">
          {health.direct} of {health.total}
        </Row>
        <Row label="Median response">
          {health.medianResponseMs === null ? '—' : formatDuration(health.medianResponseMs)}
        </Row>
        <Row label="Not seen for a day">{health.stale}</Row>
        {health.blocked > 0 && <Row label="Blocked">{health.blocked}</Row>}
        <Row label="Uptime">{formatDuration(self.uptimeSeconds * 1000)}</Row>
      </div>
    </FederationCard>
  );
};

// Memory sync, audio sync, the record mirror and what peers sent that waits for review
const SyncCard = ({ sync }) => {
  const { memories, audio, records, inbox } = sync;
  return (
    <FederationCard title="Memory sync" icon={Database}>
      <div className="divide-y divide-void-border">
        <Row label="Memories from peers" testId="overview-sync-memories">
          {memories.available ? (
            <>
              {memories.federated} from {memories.peersSynced} peer
              {memories.peersSynced === 1 ? '' : 's'} · last {ago(memories.lastSync)}
            </>
          ) : (
            <Unavailable reason={memories.reason} />
          )}
        </Row>
        <Row label="Waiting for review">
          {inbox.available ? (
            <Link to="/memories/inbox" className={linkClass}>
              {inbox.fromPeers} from peers ({inbox.total} of {inbox.cap} in the inbox)
            </Link>
          ) : (
            <Unavailable reason={inbox.reason} />
          )}
        </Row>
        <Row label="Audio from peers">
          {audio.available ? (
            <Link to="/audio/sharing" className={linkClass}>
              {audio.federated} tracks · last {ago(audio.lastSync)}
            </Link>
          ) : (
            <Unavailable reason={audio.reason} />
          )}
        </Row>
        {records.available ? (
          <>
            <Row label="Record mirror" testId="overview-sync-records">
              <Link to="/federation?tab=records" className={linkClass}>
                {records.mode === 'off'
                  ? 'Off'
                  : `${records.mirrored} records from ${records.mode} peers`}
              </Link>
            </Row>
            <Row label="Mirror runs">
              {records.lastRun ? `last ${ago(records.lastRun)}` : 'not run yet'}
              {records.scheduled && records.nextRun
                ? ` · next ${relativeTime(records.nextRun)}`
                : ''}
              {records.runs.failed > 0 && (
                <span className="text-error"> · {records.runs.failed} failed</span>
              )}
            </Row>
            <div className="py-2 space-y-1">
              <ProgressBar
                value={records.usedBytes}
                max={records.maxBytes}
                label="Mirror storage budget"
              />
              <p className="text-xs text-void-fg-muted">
                {formatBytes(records.usedBytes)} of {formatBytes(records.maxBytes)} budget
                {records.pendingApply > 0 ? ` · ${records.pendingApply} waiting to apply` : ''}
              </p>
            </div>
          </>
        ) : (
          <Row label="Record mirror">
            <Unavailable reason={records.reason} />
          </Row>
        )}
      </div>
    </FederationCard>
  );
};

// The relay wallet's $CLAWED holding: the stake that sets this server's access tier. Read only.
const TokenCard = ({ token }) => (
  <FederationCard title="Token standing" icon={Coins}>
    <div className="space-y-3" data-testid="overview-token">
      {token.wallet && (
        <div className="flex flex-wrap items-center gap-2 text-sm min-w-0">
          <Wallet className="w-4 h-4 text-void-fg-muted shrink-0" aria-hidden="true" />
          <span className="text-void-fg-primary">{token.wallet.label || 'Relay wallet'}</span>
          <code className="text-xs text-void-fg-muted font-mono break-all">
            {token.wallet.publicKey.slice(0, 6)}…{token.wallet.publicKey.slice(-4)}
          </code>
        </div>
      )}
      {token.available ? (
        <>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-2xl font-bold text-void-fg-primary">
              {formatTokens(token.balance)}
            </span>
            <span className="text-sm text-void-fg-muted">${token.symbol}</span>
            <span className="text-sm text-highlight font-medium">{token.tier}</span>
          </div>
          {token.stale && (
            <p className="text-xs text-warning" data-testid="overview-token-stale">
              Balance read {ago(token.checkedAt)}; the latest lookup failed or did not answer in
              time.
            </p>
          )}
          <div className="space-y-1">
            <ProgressBar value={tierProgress(token)} label="Progress to the next tier" />
            <p className="text-xs text-void-fg-muted">
              {token.nextTier
                ? `${formatTokens(token.nextTier.remaining)} more for ${token.nextTier.name} (${formatTokens(token.nextTier.threshold)})`
                : 'Highest tier reached'}
            </p>
          </div>
        </>
      ) : (
        <p className="text-sm text-warning" data-testid="overview-token-unavailable">
          {TOKEN_REASONS[token.reason]}
          {token.reason === 'no-wallet' && (
            <>
              {' '}
              <Link to="/wallet" className={linkClass}>
                Open Wallet
              </Link>
            </>
          )}
        </p>
      )}
      <ul className="space-y-1 text-xs" aria-label="Federation access by tier">
        {token.gates.map(gate => (
          <li key={gate.feature} className="flex flex-wrap justify-between gap-x-2">
            <span className={gate.open ? 'text-void-fg-primary' : 'text-void-fg-muted'}>
              {gate.open ? '✓' : gate.open === null ? '?' : '·'}{' '}
              {GATE_LABELS[gate.feature] || gate.feature}
            </span>
            <span className="ml-auto text-void-fg-muted">{gate.tier}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-void-fg-muted">
        Read from the chain; nothing is signed or sent from here. The relay applies its own
        threshold when this server signs in.
      </p>
    </div>
  </FederationCard>
);

// Every peer with its presence, health and when each kind of sync last reached it
const PeerSyncList = ({ peers, sync }) => (
  <FederationCard title="Peer sync status" icon={Users}>
    {peers.length === 0 ? (
      <EmptyState
        compact
        icon={Users}
        title="No peers yet"
        hint="Peers on the relay appear by themselves; add one by address on the Network tab."
        action={
          <Link to="/federation?tab=network" className={linkClass}>
            Go to Network
          </Link>
        }
      />
    ) : (
      <ul className="divide-y divide-void-border" data-testid="overview-peers">
        {peers.map(peer => (
          <li
            key={peer.serverId}
            className="py-2 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_34rem] items-center gap-x-4 gap-y-1 text-sm"
            data-testid={`overview-peer-${peer.serverId}`}
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-void-fg-primary font-medium truncate">{peerLabel(peer)}</span>
                <StatusBadge status={peer.trustLevel} />
              </div>
              <div className="text-xs text-void-fg-muted break-all">
                {peer.name ? `${peer.serverId} · ` : ''}
                {presenceText(peer)} · seen {ago(peer.lastSeen)}
              </div>
            </div>
            <div className="text-xs text-void-fg-muted grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5">
              <span>
                Health{' '}
                <span className={TONE_TEXT[healthTone(peer.healthScore)]}>
                  {percent(peer.healthScore)}
                </span>
              </span>
              <span>
                Memories{' '}
                {syncWhen(sync.memories.available, peer.sync.memories, m => ago(m.lastSync))}
              </span>
              <span>
                Audio {syncWhen(sync.audio.available, peer.sync.audio, a => ago(a.lastSync))}
              </span>
              <span>
                Records{' '}
                {sync.records.available
                  ? mirrorResultText(peer.sync.records) || 'none'
                  : 'unavailable'}
              </span>
            </div>
            {peer.attention.length > 0 && (
              <div className="md:col-span-2 flex flex-wrap gap-2">
                {peer.attention.map(code => (
                  <span
                    key={code}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-xs bg-warning/10 text-warning"
                  >
                    <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                    {ATTENTION_TEXT[code] || code}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    )}
  </FederationCard>
);

// The Overview tab: what the network looks like from this server, read only
const OverviewPanel = () => {
  const load = useCallback(signal => apiJson('/api/federation/dashboard', { signal }), []);
  const { data, error, loading, refetch } = useVisibleRefetch(load, { intervalMs: 60_000 });
  // A burst of peers joining or leaving (a relay reconnect) refreshes once, a second after the last event
  const timer = useRef(null);
  const refetchSoon = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(refetch, REFETCH_DEBOUNCE_MS);
  }, [refetch]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useSocketEvent(
    ['federation:peer-update', 'federation:relay-status', 'memory:inbox', 'connect'],
    refetchSoon
  );

  if (!data) {
    if (error && !loading) {
      return (
        <LoadError title="Could not load the federation overview" error={error} onRetry={refetch} />
      );
    }
    return <Spinner center label="Loading the federation overview" />;
  }

  const { health, sync, token, peers } = data;
  return (
    <div className="space-y-4" data-testid="federation-overview">
      {error && !loading && (
        <p className="text-xs text-warning" role="alert">
          Showing the overview from {ago(data.generatedAt)}; the latest refresh failed:{' '}
          {error.message}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatsCard
          label="Peers"
          value={health.total}
          icon={Users}
          tone="accent"
          hint={
            health.online === null
              ? `${health.direct} reachable directly`
              : `${health.online} online on the relay`
          }
          testId="overview-stat-peers"
        />
        <StatsCard
          label="Average health"
          value={percent(health.averageHealth)}
          icon={Activity}
          tone={healthTone(health.averageHealth)}
          hint={
            health.attention > 0
              ? `${health.attention} peer${health.attention === 1 ? '' : 's'} need attention`
              : 'Nothing needs attention'
          }
          testId="overview-stat-health"
        />
        <StatsCard
          label="Memories from peers"
          value={sync.memories.available ? sync.memories.federated : '—'}
          icon={Database}
          tone="info"
          hint={
            sync.memories.available
              ? `Last sync ${ago(sync.memories.lastSync)}`
              : 'Neo4j is not connected'
          }
          testId="overview-stat-memories"
        />
        <StatsCard
          label={`$${token.symbol} tier`}
          value={token.available ? token.tier : '—'}
          icon={Coins}
          tone="highlight"
          hint={token.available ? `${formatTokens(token.balance)} held` : 'No balance read'}
          testId="overview-stat-token"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <FederationCard
          title="Connected peers"
          icon={Network}
          actions={
            <button
              type="button"
              onClick={refetch}
              aria-label="Refresh overview"
              title="Refresh overview"
              className="touch-target p-1 rounded text-void-fg-muted hover:text-void-fg-primary"
              data-testid="overview-refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          }
        >
          <PeerConstellation self={data.self} peers={peers} health={health} />
        </FederationCard>
        <NetworkHealthCard data={data} />
        <SyncCard sync={sync} />
        <TokenCard token={token} />
      </div>

      <PeerSyncList peers={peers} sync={sync} />
    </div>
  );
};

export default OverviewPanel;
