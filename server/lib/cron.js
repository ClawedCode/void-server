// Five-field cron expressions (minute hour day-of-month month day-of-week), evaluated in the
// server's local time. Fields accept *, n, a-b, lists (a,b), steps (*/n, a-b/n, a/n) and
// three-letter month and weekday names; day-of-week 7 is Sunday. As in classic cron, when both
// day-of-month and day-of-week are restricted a day matches if either does.
// Macros: @hourly, @daily (@midnight), @weekly, @monthly, @yearly (@annually).
// Invalid expressions throw HttpError(400), so callers validating request input can let it propagate.
const { HttpError } = require('./http-error');

const MACROS = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *'
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', label: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS, nameBase: 1 },
  { name: 'dow', label: 'day of week', min: 0, max: 7, names: DAYS, nameBase: 0 }
];

// Searching further than this many days means the expression can never match (e.g. Feb 30);
// 8 years covers Feb 29 across a skipped leap year (2100).
const SEARCH_DAYS = 366 * 8 + 2;

const fail = (expr, why) => { throw new HttpError(400, `Invalid cron expression "${expr}": ${why}`); };

const parseValue = (text, field, expr) => {
  const lower = text.toLowerCase();
  const named = field.names ? field.names.indexOf(lower) : -1;
  if (named >= 0) return named + field.nameBase;
  if (!/^\d+$/.test(text)) fail(expr, `"${text}" is not a valid ${field.label || field.name}`);
  const value = Number(text);
  if (value < field.min || value > field.max) {
    fail(expr, `${field.label || field.name} ${value} is outside ${field.min}-${field.max}`);
  }
  return value;
};

const parseField = (text, field, expr) => {
  const values = new Set();
  for (const part of text.split(',')) {
    if (!part) fail(expr, `empty list item in "${text}"`);
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined) fail(expr, `"${part}" has more than one step`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) fail(expr, `step "${stepText}" must be a positive number`);
      step = Number(stepText);
    }
    let lo;
    let hi;
    if (range === '*') {
      lo = field.min;
      hi = field.max;
    } else {
      const bounds = range.split('-');
      if (bounds.length > 2) fail(expr, `"${range}" is not a valid range`);
      lo = parseValue(bounds[0], field, expr);
      // "a/n" runs from a to the end of the field
      hi = bounds.length === 2 ? parseValue(bounds[1], field, expr) : (stepText !== undefined ? field.max : lo);
      if (lo > hi) fail(expr, `range "${range}" runs backwards`);
    }
    for (let v = lo; v <= hi; v += step) values.add(field.name === 'dow' && v === 7 ? 0 : v);
  }
  return new Set([...values].sort((a, b) => a - b));
};

// Returns { minute, hour, dom, month, dow } as sorted Sets plus domAny/dowAny flags; throws on bad input.
const parseCron = (input) => {
  if (typeof input !== 'string') fail(input, 'must be a string');
  const trimmed = input.trim();
  const expr = MACROS[trimmed.toLowerCase()] || trimmed;
  if (expr.startsWith('@')) fail(input, `unknown macro ${expr}`);
  const parts = expr.split(/\s+/).filter(Boolean);
  if (parts.length !== 5) fail(input, 'expected 5 fields (minute hour day-of-month month day-of-week)');
  const cron = {};
  FIELDS.forEach((field, i) => { cron[field.name] = parseField(parts[i], field, input); });
  cron.domAny = parts[2] === '*';
  cron.dowAny = parts[4] === '*';
  return cron;
};

const dayMatches = (cron, date) => {
  if (!cron.month.has(date.getMonth() + 1)) return false;
  const dom = cron.dom.has(date.getDate());
  const dow = cron.dow.has(date.getDay());
  if (!cron.domAny && !cron.dowAny) return dom || dow;
  return dom && dow;
};

// Next matching time (ms) strictly after `afterMs`, or null when the expression never matches.
const nextCronTime = (cron, afterMs) => {
  const start = new Date(afterMs);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  const hours = [...cron.hour];
  const minutes = [...cron.minute];

  let day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let i = 0; i < SEARCH_DAYS; i++) {
    if (dayMatches(cron, day)) {
      const first = i === 0;
      for (const h of hours) {
        if (first && h < start.getHours()) continue;
        for (const m of minutes) {
          if (first && h === start.getHours() && m < start.getMinutes()) continue;
          const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
          if (candidate > afterMs) return candidate;
        }
      }
    }
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  }
  return null;
};

module.exports = { parseCron, nextCronTime, MACROS };
