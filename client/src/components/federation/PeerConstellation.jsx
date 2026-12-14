import {
  BAND_COLORS,
  TRUST_COLORS,
  constellationLayout,
  constellationSummary,
  isUnreachable,
  peerLabel,
  percent,
  presenceText,
} from '../../lib/federationOverview.js';

const SIZE = 320;
const LABEL_LIMIT = 12; // above this many nodes the names would overlap; the list below has them

const shortName = peer => (peer.name ? peerLabel(peer) : peer.serverId.replace(/^void-/, ''));

// This server at the centre and its peers on rings by trust. Fill: trust level; outline: health band;
// solid line: a direct address, dashed: relay only; faded: relay only and not on the relay now.
const PeerConstellation = ({ self, peers, health }) => {
  const { center, rings, nodes, hidden } = constellationLayout(peers, { size: SIZE });
  const showLabels = nodes.length <= LABEL_LIMIT;

  return (
    <div className="space-y-3">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="w-full max-w-sm mx-auto block"
        role="img"
        aria-label={`Peer constellation: ${constellationSummary(peers, health)}`}
        data-testid="peer-constellation"
      >
        {rings.map(ring => (
          <circle
            key={ring.id}
            cx={center}
            cy={center}
            r={ring.radius}
            fill="none"
            strokeDasharray="2 4"
            style={{ stroke: 'var(--color-text-disabled)' }}
          />
        ))}
        {nodes.map(({ peer, x, y }) => (
          <line
            key={`edge-${peer.serverId}`}
            x1={center}
            y1={center}
            x2={x}
            y2={y}
            strokeWidth="1"
            strokeDasharray={peer.reach === 'relay' ? '3 3' : undefined}
            opacity={isUnreachable(peer) ? 0.25 : 0.55}
            style={{ stroke: 'var(--color-border)' }}
          />
        ))}
        <circle
          cx={center}
          cy={center}
          r="11"
          style={{ fill: 'var(--color-primary)', stroke: 'var(--color-background)' }}
          strokeWidth="3"
        >
          <title>{`This server: ${self?.name || self?.serverId || ''}`}</title>
        </circle>
        {nodes.map(({ peer, x, y }) => (
          <g key={peer.serverId} opacity={isUnreachable(peer) ? 0.45 : 1}>
            <circle
              cx={x}
              cy={y}
              r="7"
              strokeWidth="2.5"
              style={{ fill: TRUST_COLORS[peer.trustLevel], stroke: BAND_COLORS[peer.band] }}
            >
              <title>
                {`${shortName(peer)} (${peer.serverId}): ${peer.trustLevel}, health ${percent(peer.healthScore)}, ${presenceText(peer)}`}
              </title>
            </circle>
            {showLabels && (
              <text
                x={x}
                y={y + 18}
                textAnchor="middle"
                fontSize="9"
                style={{ fill: 'var(--color-text-secondary)' }}
              >
                {shortName(peer).slice(0, 14)}
              </text>
            )}
          </g>
        ))}
      </svg>

      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-void-fg-muted" aria-label="Legend">
        {Object.entries(TRUST_COLORS).map(([level, color]) => (
          <li key={level} className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: color }} />
            {level}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span
            className="w-2.5 h-2.5 rounded-full border-2"
            style={{ borderColor: BAND_COLORS.failing }}
          />
          outline: health
        </li>
        <li>dashed line: relay only</li>
        {health?.online !== null && <li>faded: relay only and offline</li>}
      </ul>
      {hidden > 0 && (
        <p className="text-xs text-void-fg-muted" data-testid="constellation-hidden">
          {hidden} more peer{hidden === 1 ? '' : 's'} not drawn; all are listed below.
        </p>
      )}
    </div>
  );
};

export default PeerConstellation;
