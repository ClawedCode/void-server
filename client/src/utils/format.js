// Shared display formatters. Each takes options so a screen keeps its exact wording.

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

// formatBytes(2048) -> "2 KB". Options:
//   units  - largest unit shown is the last entry (default up to TB)
//   fixed  - digits after the point for every unit above B (default: up to 2, trailing zeros trimmed)
//   empty  - result for a missing or non-numeric size (default "0 B")
export const formatBytes = (bytes, { units = BYTE_UNITS, fixed = null, empty = '0 B' } = {}) => {
  if (!Number.isFinite(bytes)) return empty;
  if (!bytes) return '0 B';
  const i = Math.min(Math.max(Math.floor(Math.log(bytes) / Math.log(1024)), 0), units.length - 1);
  const value = bytes / 1024 ** i;
  if (i === 0) return `${bytes} ${units[0]}`;
  const text = fixed === null ? String(Math.round(value * 100) / 100) : value.toFixed(fixed);
  return `${text} ${units[i]}`;
};

const DATE_STYLES = {
  datetime: d => d.toLocaleString(),
  date: d => d.toLocaleDateString(),
  short: d => d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
};

// formatDate(iso) -> locale date and time. Options:
//   style    - 'datetime' (default), 'date' (locale date only) or 'short' ("Jan 5, 2026")
//   fallback - result for a missing or invalid value (default "Never")
export const formatDate = (value, { style = 'datetime', fallback = 'Never' } = {}) => {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : DATE_STYLES[style](date);
};

// formatDuration(125_000) -> "2 min 5 s". With compact: "2.1m" / "850ms" / "1.5s".
export const formatDuration = (ms, { compact = false, empty = '—' } = {}) => {
  if (ms === null || ms === undefined) return empty;
  if (compact) {
    if (ms < 1000) return `${ms}ms`;
    if (ms < MINUTE) return `${(ms / 1000).toFixed(1)}s`;
    return `${(ms / MINUTE).toFixed(1)}m`;
  }
  if (ms < 1000) return `${ms} ms`;
  if (ms < MINUTE) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < HOUR) {
    const min = Math.floor(ms / MINUTE);
    const sec = Math.round((ms % MINUTE) / 1000);
    return sec ? `${min} min ${sec} s` : `${min} min`;
  }
  const hours = Math.floor(ms / HOUR);
  const min = Math.round((ms % HOUR) / MINUTE);
  return min ? `${hours} h ${min} min` : `${hours} h`;
};

// Long: "in 5 min", "3 h ago", "in 2 days" (past or future). Missing or invalid -> "—".
// Short: "5m ago", "3h ago", "2d ago", then a date; never in the future. Missing or invalid -> "".
export const relativeTime = (iso, now = Date.now(), { short = false } = {}) => {
  const at = Date.parse(iso || '');
  if (Number.isNaN(at)) return short ? '' : '—';
  if (short) {
    const elapsed = Math.max(0, now - at);
    if (elapsed < MINUTE) return 'just now';
    if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
    if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
    if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d ago`;
    return new Date(at).toLocaleDateString();
  }
  const diff = at - now;
  const abs = Math.abs(diff);
  if (abs < MINUTE) return diff >= 0 ? 'in less than a minute' : 'just now';
  const mins = Math.round(abs / MINUTE);
  const hours = Math.round(abs / HOUR);
  const days = Math.round(abs / DAY);
  const amount =
    mins < 60 ? `${mins} min` : hours < 48 ? `${hours} h` : `${days} day${days === 1 ? '' : 's'}`;
  return diff >= 0 ? `in ${amount}` : `${amount} ago`;
};
