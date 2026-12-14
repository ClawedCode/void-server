import {
  BadgeCheck,
  Radio,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Unlock,
  Users,
} from 'lucide-react';
import FederationCard from './FederationCard';
import StatusBadge from './StatusBadge';
import TrustLevelSelector from './TrustLevelSelector';
import { peerLabel } from '../../lib/federationOverview.js';

// Why a peer's `reverify` mark asks for another verification (set by core migration 011, see docs/FEDERATION.md)
const REVERIFY_HINT =
  'An earlier release marked this peer verified without checking its signature, so it was put back to "seen". Verify it again, or set its trust level yourself if you know the peer by other means.';

// Table of known peers with trust, health and verify/block/delete actions
const PeersCard = ({
  neo4jPeers,
  status,
  relayStatus,
  changeTrustLevel,
  verifyPeer,
  verifying,
  unblockPeer,
  blockPeer,
  deletePeer,
}) => (
  <FederationCard
    title={`Peers (${neo4jPeers.length})`}
    icon={Users}
    actions={
      <span className="text-xs text-void-fg-muted">
        Memory: {status?.peers?.memory?.total || 0} | Neo4j: {neo4jPeers.length}
      </span>
    }
  >
    {neo4jPeers.length === 0 ? (
      <div className="text-center text-void-fg-muted py-8">
        No peers connected yet. Add a peer above to start federating.
      </div>
    ) : (
      <div className="overflow-x-auto">
        {neo4jPeers.some(peer => peer.reverify && peer.trustLevel !== 'blocked') && (
          <div
            className="mb-3 flex items-start gap-2 rounded border border-warning/30 bg-warning/10 p-3 text-xs text-void-fg-primary"
            role="status"
            data-testid="reverify-notice"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 text-warning" />
            <span>
              Peers marked <strong>Re-verify</strong> were verified by an earlier release that did
              not check their signature. They were put back to &quot;seen&quot;, so they can no
              longer request memories or audio from this server or send it any. Press{' '}
              <strong>Verify</strong> on each to check it against the key on record.
            </span>
          </div>
        )}
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-void-fg-muted border-b border-void-border">
              <th className="pb-2 font-medium">Server ID</th>
              <th className="pb-2 font-medium">Endpoint</th>
              <th className="pb-2 font-medium">Trust</th>
              <th className="pb-2 font-medium">Health</th>
              <th className="pb-2 font-medium">Capabilities</th>
              <th className="pb-2 font-medium">Last Seen</th>
              <th className="pb-2 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-void-border">
            {neo4jPeers.map(peer => {
              const isViaRelay = peer.endpoint?.startsWith('relay://');
              const isOnlineNow = relayStatus?.peers?.some(p => p.serverId === peer.serverId);
              return (
                <tr key={peer.serverId} className="text-void-fg-primary">
                  <td className="py-2 font-mono text-xs" title={peer.serverId}>
                    {peerLabel(peer)}
                    {isOnlineNow && (
                      <span
                        className="ml-1 inline-block w-2 h-2 bg-success rounded-full"
                        title="Online now"
                      />
                    )}
                  </td>
                  <td className="py-2 text-xs truncate max-w-32">
                    {isViaRelay ? (
                      <span className="flex items-center gap-1">
                        <Radio className="w-3 h-3 text-highlight" />
                        <span className="text-highlight">via relay</span>
                      </span>
                    ) : (
                      peer.endpoint
                    )}
                  </td>
                  <td className="py-2">
                    {peer.isProtected || peer.trustLevel === 'blocked' ? (
                      <StatusBadge status={peer.trustLevel} />
                    ) : (
                      <TrustLevelSelector
                        serverId={peer.serverId}
                        currentLevel={peer.trustLevel}
                        onChange={changeTrustLevel}
                      />
                    )}
                    {peer.reverify && peer.trustLevel !== 'blocked' && (
                      <div
                        className="mt-1 flex items-center gap-1 text-xs text-warning"
                        title={REVERIFY_HINT}
                        data-testid={`reverify-hint-${peer.serverId}`}
                      >
                        <ShieldAlert className="w-3 h-3 shrink-0" />
                        <span>Re-verify</span>
                      </div>
                    )}
                  </td>
                  <td className="py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-16 h-1.5 bg-void-bg-tertiary rounded-full overflow-hidden">
                        <div
                          className="h-full bg-success rounded-full"
                          style={{ width: `${(peer.healthScore || 0) * 100}%` }}
                        />
                      </div>
                      <span className="text-xs text-void-fg-muted">
                        {Math.round((peer.healthScore || 0) * 100)}%
                      </span>
                    </div>
                  </td>
                  <td className="py-2">
                    <div className="flex gap-1 flex-wrap">
                      {peer.capabilities?.slice(0, 3).map(cap => (
                        <span
                          key={cap}
                          className="px-1.5 py-0.5 text-xs bg-void-bg-tertiary rounded"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-2 text-xs text-void-fg-muted">
                    {peer.lastSeen ? new Date(peer.lastSeen).toLocaleString() : 'Never'}
                  </td>
                  <td className="py-2">
                    {peer.isProtected ? (
                      <div
                        className="flex items-center gap-1 text-void-fg-muted"
                        title="Protected bootstrap peer"
                      >
                        <ShieldCheck className="w-4 h-4 text-success" />
                        <span className="text-xs">Protected</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        {peer.trustLevel === 'blocked' ? (
                          <button
                            onClick={() => unblockPeer(peer.serverId)}
                            className="p-1 hover:bg-void-bg-tertiary rounded text-success"
                            title="Unblock peer"
                          >
                            <Unlock className="w-4 h-4" />
                          </button>
                        ) : (
                          <>
                            <button
                              onClick={() => verifyPeer(peer.serverId)}
                              disabled={isViaRelay || verifying === peer.serverId}
                              className="flex items-center gap-1 px-2 py-1 hover:bg-void-bg-tertiary rounded text-success text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              title={
                                isViaRelay
                                  ? 'Reachable only through the relay: verification needs a reachable address'
                                  : 'Verify peer: challenge it to prove it holds its key'
                              }
                              data-testid={`verify-peer-${peer.serverId}`}
                            >
                              <BadgeCheck
                                className={`w-4 h-4 ${verifying === peer.serverId ? 'animate-pulse' : ''}`}
                              />
                              <span>Verify</span>
                            </button>
                            <button
                              onClick={() => blockPeer(peer)}
                              className="flex items-center gap-1 px-2 py-1 hover:bg-void-bg-tertiary rounded text-warning text-xs"
                              title="Block peer"
                            >
                              <ShieldOff className="w-4 h-4" />
                              <span>Block</span>
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => deletePeer(peer)}
                          className="p-1 hover:bg-void-bg-tertiary rounded text-error"
                          title="Delete peer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    )}
  </FederationCard>
);

export default PeersCard;
