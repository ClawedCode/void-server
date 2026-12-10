// One mapping for Splash runtime states (GET /api/ai/runtimes → splash.state), shared by the Splash card and the
// dashboard. tone is a Pill tone; badge is the dashboard StatusBadge status.
const SPLASH_STATES = {
  ready: { tone: 'success', badge: 'connected', label: 'Running' },
  loading: { tone: 'warning', badge: 'loading', label: 'Loading' },
  stopped: { tone: 'warning', badge: 'disconnected', label: 'Stopped' },
  'not-installed': { tone: 'muted', badge: 'disconnected', label: 'Not installed' },
  unsupported: { tone: 'muted', badge: 'disconnected', label: 'Unsupported on this machine' },
  external: { tone: 'error', badge: 'disconnected', label: 'Port in use by another process' },
  unrecognized: { tone: 'error', badge: 'disconnected', label: 'Unrecognized server on the port' },
};

export const splashStateView = state =>
  SPLASH_STATES[state] || { tone: 'muted', badge: 'disconnected', label: state || 'Unknown' };
