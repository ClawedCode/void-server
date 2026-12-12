// Pure helpers for the Network exposure widget (GET /api/system/exposure) and the Tailscale HTTPS card
// (GET /api/system/tailscale). Theme classes only.

const TONES = {
  ok: { text: 'text-success', bg: 'bg-success/10' },
  warn: { text: 'text-warning', bg: 'bg-warning/10' },
  info: { text: 'text-info', bg: 'bg-info/10' },
};

// Unknown tones read as warnings so they are never mistaken for safe.
export const toneView = tone => TONES[tone] || TONES.warn;

export const bindLabel = bind => {
  if (!bind) return 'Unknown';
  const host = bind.address.includes(':') ? `[${bind.address}]` : bind.address;
  return `${host}:${bind.port}${bind.allInterfaces ? ' (all interfaces)' : ''}`;
};

const KINDS = { lan: 'LAN', tailscale: 'Tailnet', public: 'Public' };
export const kindLabel = kind => KINDS[kind] || kind;

export const reachLabel = reachable => {
  if (!reachable?.beyondLoopback) return { tone: 'ok', text: 'This machine only' };
  if (reachable.public) return { tone: 'warn', text: 'Public address' };
  if (reachable.lan && reachable.tailnet) return { tone: 'warn', text: 'LAN and tailnet' };
  if (reachable.lan) return { tone: 'warn', text: 'LAN' };
  return { tone: 'ok', text: 'Tailnet only' };
};

export const tlsLabel = tls => {
  if (!tls?.detected) return { tone: 'warn', text: 'No HTTPS' };
  if (tls.tailscaleServe) return { tone: 'ok', text: 'Tailscale HTTPS' };
  return { tone: 'info', text: 'Reverse proxy (TRUST_PROXY)' };
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const authLabel = auth => {
  if (!auth) return 'Unknown';
  const parts = [auth.ownerPasswordSet ? 'Password set' : 'Owner key only'];
  if (auth.activeSessions > 0) parts.push(`${plural(auth.activeSessions, 'device')} signed in`);
  if (auth.adminTokenSet) parts.push('ADMIN_TOKEN set');
  return parts.join(' · ');
};

const STATE_LABELS = {
  missing: 'Not installed',
  stopped: 'Not running',
  'turned-off': 'Turned off',
  'logged-out': 'Logged out',
  'needs-approval': 'Awaiting approval',
  'needs-https': 'HTTPS not enabled',
  conflict: 'Port 443 in use',
  timeout: 'No answer',
  error: 'Unreadable',
};

// Only "off" may be turned on and only "on" turned off; every other state needs a step outside void-server.
export const tailscaleView = status => {
  if (status?.state === 'on') {
    return status.funnel
      ? { tone: 'warn', label: 'On (Funnel public)', canEnable: false, canDisable: true }
      : { tone: 'ok', label: 'On', canEnable: false, canDisable: true };
  }
  if (status?.state === 'off')
    return { tone: 'info', label: 'Off', canEnable: true, canDisable: false };
  return {
    tone: 'warn',
    label: STATE_LABELS[status?.state] || 'Checking',
    canEnable: false,
    canDisable: false,
  };
};
