// Pure helpers behind the Federation Records tab: sizes, the storage budget, a peer's last run,
// the Run now button and the mirror settings check. No React here so node --test can import it.

export const MIB = 1024 * 1024;
export const MODES = ['trusted', 'verified', 'off'];
export const SETTING_BOUNDS = {
  maxBytes: [MIB, 16 * 1024 * MIB],
  maxPerPeer: [1, 5000],
  fetchTimeoutMs: [1000, 120000],
};

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

// The value as shown in a unit: whole bytes, else one decimal
const rounded = (value, unit) => (unit === 0 ? Math.round(value) : Number(value.toFixed(1)));

// 0 B, 1023 B, 1 KiB, 1.5 KiB, 256 MiB; a value that rounds to 1024 shows as 1 of the next unit
export const formatBytes = n => {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  let value = n;
  let unit = 0;
  while (rounded(value, unit) >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${rounded(value, unit)} ${UNITS[unit]}`;
};

// How much of the storage budget the mirrored records use; fraction is 0..1
export const budgetUse = (usage, maxBytes) => {
  const bytes = Number.isFinite(usage?.bytes) && usage.bytes > 0 ? usage.bytes : 0;
  const fraction = maxBytes > 0 ? Math.min(1, bytes / maxBytes) : 0;
  return { fraction, label: `${formatBytes(bytes)} of ${formatBytes(maxBytes)} used` };
};

// One line on a peer's last mirror run
export const peerRunLine = peer => {
  const when = peer?.lastRun ? new Date(peer.lastRun).toLocaleString() : null;
  if (!peer?.lastRun || !peer.result) return 'Never run';
  if (peer.result === 'ok') return `OK · ${peer.stored ?? 0} stored · ${when}`;
  if (peer.result === 'skipped') return peer.error ? `Skipped: ${peer.error}` : 'Skipped';
  return `Error: ${peer.error || 'unknown'} · ${when}`;
};

// The Run now button: `job` is the mirror job from GET /api/jobs, missing until federation has started it
export const runNowState = ({ job, starting }) => {
  if (!job) {
    return {
      disabled: true,
      label: 'Run now',
      reason: 'Mirroring runs once federation has started.',
    };
  }
  const running = Boolean(starting || job.running);
  return { disabled: running, label: running ? 'Running...' : 'Run now', reason: null };
};

const isIntIn = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;

// null when the draft can be saved, else a sentence for the owner
export const settingsProblem = draft => {
  if (!draft || typeof draft !== 'object') return 'The settings are missing.';
  if (!MODES.includes(draft.mode)) return 'Choose which peers to mirror.';
  if (!isIntIn(draft.maxBytes, SETTING_BOUNDS.maxBytes)) {
    return 'Storage budget must be a whole number of MiB from 1 to 16384.';
  }
  if (!isIntIn(draft.maxPerPeer, SETTING_BOUNDS.maxPerPeer)) {
    return 'Records per peer must be a whole number from 1 to 5000.';
  }
  if (!isIntIn(draft.fetchTimeoutMs, SETTING_BOUNDS.fetchTimeoutMs)) {
    return 'Fetch timeout must be a whole number of seconds from 1 to 120.';
  }
  if (typeof draft.autoPropose !== 'boolean') return 'Choose whether to propose new records.';
  return null;
};

// A long id for display: the start and end with an ellipsis between
export const shortId = (id, head = 10, tail = 6) => {
  const text = typeof id === 'string' ? id : '';
  return text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text;
};

export const formatDate = iso => (iso ? new Date(iso).toLocaleString() : 'unknown date');
