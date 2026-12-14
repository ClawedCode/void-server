// Pure helpers behind the Federation Overview tab (GET /api/federation/dashboard): the peer
// constellation layout, token amounts, health and sync wording. No React here so node --test can import it.

// Trust colours, the same as StatusBadge's pills and the Trust Graph
export const TRUST_COLORS = {
  trusted: 'var(--color-highlight)',
  verified: 'var(--color-info)',
  seen: 'var(--color-warning)',
  unknown: 'var(--color-text-tertiary)',
};

export const BAND_COLORS = {
  healthy: 'var(--color-success)',
  degraded: 'var(--color-warning)',
  failing: 'var(--color-error)',
};

// A peer's display name: the name it advertises when that is text, else its server ID. Relay peers come
// straight from the hub's manifests, so their name is not checked anywhere else.
export const peerLabel = peer => {
  const name = typeof peer?.customName === 'string' ? peer.customName : peer?.name;
  return typeof name === 'string' && name.trim()
    ? name.trim().slice(0, 64)
    : String(peer?.serverId ?? '');
};

// One peer's last sync of a kind, or "unavailable" when the source could not be read this time
export const syncWhen = (available, entry, format) => {
  if (!available) return 'unavailable';
  return entry ? format(entry) : 'never';
};

// Rings from the centre outwards: the peers this server trusts most sit closest to it
export const RINGS = [
  { id: 'inner', label: 'Trusted and verified', levels: ['trusted', 'verified'] },
  { id: 'middle', label: 'Seen on the relay', levels: ['seen'] },
  { id: 'outer', label: 'Unknown', levels: ['unknown'] },
];

// Most nodes drawn on one ring; the rest are counted, not drawn (the list below names every peer)
export const RING_CAPACITY = [16, 24, 32];

/**
 * Positions for the constellation: this server at the centre, each peer on its trust ring, spread evenly
 * and turned a little per ring so rings don't line up. Peers keep the server's order (healthiest first),
 * so the ones left out of a full ring are the least healthy. Coordinates are in a size x size viewBox.
 */
export const constellationLayout = (peers, { size = 320 } = {}) => {
  const center = size / 2;
  const step = (center - 28) / RINGS.length;
  let hidden = 0;
  const nodes = [];
  const rings = RINGS.map((ring, index) => {
    const radius = step * (index + 1);
    const members = (peers || []).filter(p => ring.levels.includes(p.trustLevel));
    const shown = members.slice(0, RING_CAPACITY[index]);
    hidden += members.length - shown.length;
    const offset = -Math.PI / 2 + index * 0.35;
    shown.forEach((peer, i) => {
      const angle = offset + (2 * Math.PI * i) / shown.length;
      nodes.push({
        peer,
        ring: ring.id,
        x: Math.round((center + radius * Math.cos(angle)) * 10) / 10,
        y: Math.round((center + radius * Math.sin(angle)) * 10) / 10,
      });
    });
    return { ...ring, radius, count: members.length };
  });
  return { center, rings, nodes, hidden };
};

// 950 -> "950", 12_500 -> "12.5K", 2_000_000 -> "2M", 1_234_567 -> "1.23M"
export const formatTokens = amount => {
  if (!Number.isFinite(amount)) return '—';
  const abs = Math.abs(amount);
  const trim = n => String(Math.round(n * 100) / 100);
  if (abs >= 1e9) return `${trim(amount / 1e9)}B`;
  if (abs >= 1e6) return `${trim(amount / 1e6)}M`;
  if (abs >= 1e3) return `${trim(amount / 1e3)}K`;
  return trim(amount);
};

// How far a balance has come from its tier towards the next one, 0..100; 100 at the top tier
export const tierProgress = token => {
  if (!token || token.balance === null || token.balance === undefined) return 0;
  if (!token.nextTier) return 100;
  const floor = token.tiers?.[token.tier] ?? 0;
  const span = token.nextTier.threshold - floor;
  return span > 0 ? Math.max(0, Math.min(100, ((token.balance - floor) / span) * 100)) : 0;
};

// Why the token standing has no balance
export const TOKEN_REASONS = {
  'no-wallet': 'No relay wallet. Add one on the Wallet page and the relay signs in with it.',
  'lookup-failed':
    'The balance could not be looked up (the Solana RPC did not answer). It is retried on the next refresh.',
};

// The federation gates by name
export const GATE_LABELS = {
  'federation:relay_auth': 'Sign in to the relay',
  'federation:sync_memories': 'Receive the federated memory backlog',
  'federation:read_memories': 'Read shared memories',
  'federation:write_memories': 'Write shared memories',
  'federation:sync_peers': 'Sync with peers',
  'federation:admin': 'Network administration',
};

export const ATTENTION_TEXT = {
  reverify: 'Verify again',
  failing: 'Failing health checks',
  'mirror-failed': 'Record mirror failed',
};

export const SYNC_REASONS = {
  'neo4j-unavailable': 'Neo4j is not connected, so memory sync states cannot be read.',
  'read-failed': 'Could not be read.',
};

// "92%" for a 0..1 score; "—" with no peers
export const percent = score => (Number.isFinite(score) ? `${Math.round(score * 100)}%` : '—');

// The tone of the average health figure
export const healthTone = average => {
  if (!Number.isFinite(average)) return 'primary';
  if (average > 0.5) return 'success';
  return average > 0.2 ? 'warning' : 'error';
};

// One line for a peer's presence. Being on the relay matters for a relay-only peer (it is unreachable
// otherwise); a peer with a direct address is reached there whether or not it is on the relay.
export const presenceText = peer => {
  if (peer.reach === 'relay') {
    if (peer.online === null) return 'relay only';
    return peer.online ? 'relay only · online' : 'relay only · offline';
  }
  return peer.online ? 'direct · also on the relay' : 'direct';
};

// Whether the constellation fades a peer: a relay-only peer that is not on the relay now
export const isUnreachable = peer => peer.reach === 'relay' && peer.online === false;

// The record mirror's result for one peer, as a short word
export const mirrorResultText = records => {
  if (!records?.lastRun || !records.result) return null;
  if (records.result === 'ok') return `${records.stored ?? 0} stored`;
  return records.result === 'skipped' ? 'skipped' : 'failed';
};

// The text for the network-wide accessible summary of the constellation
export const constellationSummary = (peers, health) => {
  if (!peers?.length) return 'No peers yet';
  const parts = [`${peers.length} peer${peers.length === 1 ? '' : 's'}`];
  if (health?.online !== null && health?.online !== undefined)
    parts.push(`${health.online} online`);
  parts.push(
    `${health?.bands?.healthy ?? 0} healthy, ${health?.bands?.degraded ?? 0} degraded, ${health?.bands?.failing ?? 0} failing`
  );
  return parts.join(', ');
};
