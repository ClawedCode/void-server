// Formatting helpers for the Usage view and cooldown pills.

export const DAY_MS = 24 * 60 * 60 * 1000;

// YYYY-MM-DD of a Date in UTC (the ledger groups days in UTC).
export const utcDay = date => date.toISOString().slice(0, 10);

export const formatCount = n => (Number.isFinite(n) ? n.toLocaleString() : '0');

export const formatCost = usd => (usd > 0 ? `$${usd.toFixed(usd < 1 ? 4 : 2)}` : '—');

export const formatMs = ms => {
  if (!Number.isFinite(ms)) return '—';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
};

// "15:05" today, "Dec 11, 15:05" on another day.
export const formatUntil = (until, now = Date.now()) => {
  const at = new Date(until);
  const sameDay = at.toDateString() === new Date(now).toDateString();
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay
    ? time
    : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};

// { 'rate-limit': 2, auth: 1 } -> "rate-limit ×2, auth ×1"
export const formatKinds = kinds =>
  Object.entries(kinds || {})
    .map(([kind, n]) => `${kind} ×${n}`)
    .join(', ');
