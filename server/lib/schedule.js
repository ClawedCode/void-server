// Job schedules: validation into one canonical shape, and next-run calculation (local time).
//
// Canonical shapes (all JSON, stored in data/scheduler/state.json when edited):
//   { type: 'cron', cron: '0 2 * * *' }                   five-field cron (see lib/cron.js)
//   { type: 'interval', everyMs: 300000 }                 fixed period
//   { type: 'window', start: '02:00', end: '04:00' }      once a day at a random time in the window
//   { type: 'manual' }                                    only runs when asked to
// Optional filters on any of them:
//   days: [0..6]                         days of week the job may run on (0 = Sunday)
//   quietHours: { start: 'HH:MM', end: 'HH:MM' }   a run due inside is deferred to the end
//
// Trigger strings ("every 5m", "daily 02:00-04:00", "manual", or a cron expression) are accepted
// wherever a schedule is, alone or as { trigger, days, quietHours }.
const { HttpError } = require('./http-error');
const { parseCron, nextCronTime } = require('./cron');

const SECOND = 1000;
const UNITS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: SECOND };
const MIN_INTERVAL_MS = 10 * SECOND;
const MAX_INTERVAL_MS = 366 * UNITS.d;
const MAX_TRIGGER_LENGTH = 200;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const EVERY_RE = /^every\s+(\d{1,9})\s*([smhd])$/i;
const WINDOW_RE = /^daily\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/i;
const FILTER_ROUNDS = 32;
const CRON_ROUNDS = 400;

const bad = (message) => new HttpError(400, message);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const minutesOf = (hhmm) => { const [, h, m] = TIME_RE.exec(hhmm); return Number(h) * 60 + Number(m); };

const checkTime = (value, label) => {
  if (typeof value !== 'string' || !TIME_RE.test(value)) throw bad(`${label} must be HH:MM (24-hour)`);
  return value;
};

const cronSchedule = (expr) => {
  if (typeof expr !== 'string') throw bad('cron must be a string');
  const cron = expr.trim();
  if (nextCronTime(parseCron(cron), Date.now()) === null) throw bad(`Cron expression "${cron}" never runs`);
  return { type: 'cron', cron };
};

const intervalSchedule = (everyMs) => {
  if (!Number.isInteger(everyMs)) throw bad('everyMs must be a whole number of milliseconds');
  if (everyMs < MIN_INTERVAL_MS || everyMs > MAX_INTERVAL_MS) throw bad('Interval must be between 10 seconds and 366 days');
  return { type: 'interval', everyMs };
};

const windowSchedule = (start, end) => {
  checkTime(start, 'Window start');
  checkTime(end, 'Window end');
  if (start === end) throw bad('Window start and end must differ');
  return { type: 'window', start, end };
};

const parseTrigger = (text) => {
  if (typeof text !== 'string' || !text.trim()) throw bad('Schedule is required');
  if (text.length > MAX_TRIGGER_LENGTH) throw bad('Schedule is too long');
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === 'manual') return { type: 'manual' };
  const every = EVERY_RE.exec(trimmed);
  if (every) return intervalSchedule(Number(every[1]) * UNITS[every[2].toLowerCase()]);
  const window = WINDOW_RE.exec(trimmed);
  if (window) return windowSchedule(window[1], window[2]);
  return cronSchedule(trimmed);
};

const fromType = (input) => {
  switch (input.type) {
    case 'cron': return cronSchedule(input.cron);
    case 'interval': return intervalSchedule(input.everyMs);
    case 'window': return windowSchedule(input.start, input.end);
    case 'manual': return { type: 'manual' };
    default: throw bad('Schedule type must be cron, interval, window or manual');
  }
};

const normalizeDays = (days) => {
  if (!Array.isArray(days) || !days.length || !days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) {
    throw bad('days must be a non-empty list of weekdays 0-6 (0 = Sunday)');
  }
  return [...new Set(days)].sort((a, b) => a - b);
};

const normalizeQuietHours = (quiet) => {
  if (!isPlainObject(quiet)) throw bad('quietHours must be { start, end }');
  const start = checkTime(quiet.start, 'Quiet hours start');
  const end = checkTime(quiet.end, 'Quiet hours end');
  if (start === end) throw bad('Quiet hours start and end must differ');
  return { start, end };
};

// Canonical schedule from a trigger string or an object; throws HttpError(400) on bad input.
const normalizeSchedule = (input) => {
  if (typeof input === 'string') return parseTrigger(input);
  if (!isPlainObject(input)) throw bad('Schedule must be a trigger string or an object');
  const schedule = input.trigger !== undefined ? parseTrigger(input.trigger) : fromType(input);
  if (input.days !== undefined) schedule.days = normalizeDays(input.days);
  if (input.quietHours !== undefined) schedule.quietHours = normalizeQuietHours(input.quietHours);
  return schedule;
};

// The trigger part of a schedule as the short text normalizeSchedule accepts.
const formatTrigger = (schedule) => {
  switch (schedule.type) {
    case 'cron': return schedule.cron;
    case 'window': return `daily ${schedule.start}-${schedule.end}`;
    case 'interval': {
      const unit = Object.keys(UNITS).find(u => schedule.everyMs % UNITS[u] === 0) || 's';
      return `every ${Math.round(schedule.everyMs / UNITS[unit])}${unit}`;
    }
    default: return 'manual';
  }
};

const scheduleKey = (schedule) => JSON.stringify(schedule);

const startOfNextDay = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); };
const minuteOfDay = (ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };

const inQuietHours = (quiet, ms) => {
  const t = minuteOfDay(ms);
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  return start < end ? t >= start && t < end : t >= start || t < end;
};

// The next moment quiet hours end, after `ms`.
const quietHoursEnd = (quiet, ms) => {
  const d = new Date(ms);
  const [h, m] = quiet.end.split(':').map(Number);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();
  return today > ms ? today : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, h, m).getTime();
};

const dayAllowed = (schedule, ms) => !schedule.days || schedule.days.includes(new Date(ms).getDay());

// Moves t forward past disallowed days and quiet hours.
const applyFilters = (schedule, t) => {
  for (let i = 0; i < FILTER_ROUNDS; i++) {
    if (!dayAllowed(schedule, t)) { t = startOfNextDay(t); continue; }
    if (schedule.quietHours && inQuietHours(schedule.quietHours, t)) { t = quietHoursEnd(schedule.quietHours, t); continue; }
    return t;
  }
  return t;
};

const nextCron = (schedule, from) => {
  const cron = parseCron(schedule.cron);
  let after = from;
  for (let i = 0; i < CRON_ROUNDS; i++) {
    const t = nextCronTime(cron, after);
    if (t === null) return null;
    if (dayAllowed(schedule, t)) return applyFilters(schedule, t);
    after = startOfNextDay(t) - 1;
  }
  return null;
};

// A random second inside the first window (on an allowed day) that is still open after `from`
// and that the job has not already run in.
const nextWindow = (schedule, from, lastRun, random) => {
  const startMin = minutesOf(schedule.start);
  const endMin = minutesOf(schedule.end);
  const overnight = endMin <= startMin;
  const base = new Date(from);
  const dayAt = (offset, minutes) =>
    new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, Math.floor(minutes / 60), minutes % 60).getTime();

  for (let k = -1; k <= 8; k++) {
    const opens = dayAt(k, startMin);
    const closes = dayAt(k + (overnight ? 1 : 0), endMin);
    if (closes <= from || !dayAllowed(schedule, opens)) continue;
    if (lastRun != null && lastRun >= opens && lastRun < closes) continue;
    const lo = Math.max(opens, from);
    const t = lo + Math.floor((random() * (closes - lo)) / SECOND) * SECOND;
    return schedule.quietHours && inQuietHours(schedule.quietHours, t) ? quietHoursEnd(schedule.quietHours, t) : t;
  }
  return null;
};

/**
 * Next run time (ms) for a schedule, or null when it never runs on its own.
 * from: cron/window look strictly after it; an interval adds its period to it.
 * lastRun: start of the previous run (windows skip a window the job already ran in).
 */
const nextRunTime = (schedule, { from, lastRun = null, random = Math.random }) => {
  switch (schedule.type) {
    case 'cron': return nextCron(schedule, from);
    case 'interval': return applyFilters(schedule, from + schedule.everyMs);
    case 'window': return nextWindow(schedule, from, lastRun, random);
    default: return null;
  }
};

module.exports = {
  normalizeSchedule,
  formatTrigger,
  scheduleKey,
  nextRunTime,
  inQuietHours,
  quietHoursEnd,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS
};
