// Wording for Settings → Jobs: job schedules in human words, run durations and relative times.
// Pure functions (unit tests import this under Node).

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const CRON_MACROS = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};
const INTERVAL_UNITS = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
  [1000, 'second'],
];
const NUMBER = /^\d+$/;
const STEP = /^\*\/(\d+)$/;

const pad = value => String(value).padStart(2, '0');
const plural = (n, word) => (n === 1 ? `Every ${word}` : `Every ${n} ${word}s`);
const sameDays = (days, wanted) =>
  days.length === wanted.length && wanted.every(d => days.includes(d));

export const WEEKDAY_LABELS = DAY_SHORT;

// "weekdays", "weekends", "Mon, Wed" (null for every day)
const daysLabel = days => {
  if (sameDays(days, [0, 1, 2, 3, 4, 5, 6])) return null;
  if (sameDays(days, [1, 2, 3, 4, 5])) return 'weekdays';
  if (sameDays(days, [0, 6])) return 'weekends';
  return days.map(d => DAY_SHORT[d]).join(', ');
};

// Cron day-of-week field -> sorted day numbers, or null when it has steps or is unreadable
const parseCronDays = field => {
  const days = new Set();
  for (const part of field.toLowerCase().split(',')) {
    const bounds = part.split('-').map(v => (NUMBER.test(v) ? Number(v) : DAY_NAMES.indexOf(v)));
    if (!bounds.length || bounds.length > 2 || bounds.some(v => v < 0 || v > 7)) return null;
    const [lo, hi = lo] = bounds;
    if (lo > hi) return null;
    for (let d = lo; d <= hi; d++) days.add(d % 7);
  }
  return [...days].sort((a, b) => a - b);
};

const describeCron = expr => {
  const text = String(expr || '').trim();
  const parts = (CRON_MACROS[text.toLowerCase()] || text).split(/\s+/);
  if (parts.length !== 5) return `Cron: ${text}`;
  const [minute, hour, dom, month, dow] = parts;
  const anyDay = dom === '*' && month === '*' && dow === '*';
  const time = NUMBER.test(minute) && NUMBER.test(hour) ? `${pad(hour)}:${pad(minute)}` : null;

  if (anyDay && minute === '*' && hour === '*') return 'Every minute';
  if (anyDay && STEP.test(minute) && hour === '*')
    return plural(Number(STEP.exec(minute)[1]), 'minute');
  if (anyDay && NUMBER.test(minute) && hour === '*') return `Hourly at :${pad(minute)}`;
  if (anyDay && minute === '0' && STEP.test(hour))
    return plural(Number(STEP.exec(hour)[1]), 'hour');
  if (anyDay && time) return `Daily at ${time}`;
  if (time && dom === '*' && month === '*') {
    const days = parseCronDays(dow);
    if (days?.length === 1) return `Weekly on ${DAY_FULL[days[0]]} at ${time}`;
    const label = days && daysLabel(days);
    if (label) return `${label[0].toUpperCase()}${label.slice(1)} at ${time}`;
  }
  if (time && NUMBER.test(dom) && month === '*' && dow === '*')
    return `Monthly on day ${Number(dom)} at ${time}`;
  return `Cron: ${text}`;
};

const describeInterval = everyMs => {
  const [unit, word] = INTERVAL_UNITS.find(([ms]) => everyMs % ms === 0) || [1, 'millisecond'];
  return plural(everyMs / unit, word);
};

const describeTrigger = schedule => {
  switch (schedule.type) {
    case 'cron':
      return describeCron(schedule.cron);
    case 'interval':
      return describeInterval(schedule.everyMs);
    case 'window':
      return `Daily at a random time between ${schedule.start} and ${schedule.end}`;
    case 'manual':
      return 'Manual only';
    default:
      return 'Unknown schedule';
  }
};

// "Daily at 02:00, weekdays, paused 22:00–07:00"
export const describeSchedule = schedule => {
  if (!schedule || typeof schedule !== 'object') return 'Unknown schedule';
  const parts = [describeTrigger(schedule)];
  const days = Array.isArray(schedule.days) ? daysLabel(schedule.days) : null;
  if (days) parts.push(['weekdays', 'weekends'].includes(days) ? days : `on ${days}`);
  if (schedule.quietHours)
    parts.push(`paused ${schedule.quietHours.start}–${schedule.quietHours.end}`);
  return parts.join(', ');
};

export const formatDuration = ms => {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) {
    const min = Math.floor(ms / 60_000);
    const sec = Math.round((ms % 60_000) / 1000);
    return sec ? `${min} min ${sec} s` : `${min} min`;
  }
  const hours = Math.floor(ms / 3_600_000);
  const min = Math.round((ms % 3_600_000) / 60_000);
  return min ? `${hours} h ${min} min` : `${hours} h`;
};

// "in 5 min", "3 h ago", "in 2 days"
export const relativeTime = (iso, now = Date.now()) => {
  if (!iso) return '—';
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  if (abs < 60_000) return diff >= 0 ? 'in less than a minute' : 'just now';
  const mins = Math.round(abs / 60_000);
  const hours = Math.round(abs / 3_600_000);
  const days = Math.round(abs / 86_400_000);
  const amount =
    mins < 60 ? `${mins} min` : hours < 48 ? `${hours} h` : `${days} day${days === 1 ? '' : 's'}`;
  return diff >= 0 ? `in ${amount}` : `${amount} ago`;
};
