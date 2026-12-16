// The Calendar page's pure helpers: grouping, the import summary, the event form and its repeat choices. All time
// zone work and every expansion of a repeating event is done by the server (labels arrive ready, in the owner's zone).

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Events (already sorted) split into upcoming (not passed) and past (newest first) */
export const splitEvents = events => ({
  upcoming: events.filter(e => !e.passed),
  past: events.filter(e => e.passed).reverse(),
});

/** [[day, events]] in order, for events that carry `day` (YYYY-MM-DD in the owner's zone) */
export const groupByDay = events => {
  const groups = new Map();
  for (const e of events) {
    if (!groups.has(e.day)) groups.set(e.day, []);
    groups.get(e.day).push(e);
  }
  return [...groups.entries()];
};

const SKIPPED = {
  cancelled: 'cancelled',
  'recurrence-override': 'changed occurrences without a repeating event to belong to',
  'no-start': 'without a start',
  'bad-date': 'with a date that could not be read',
  malformed: 'with lines that could not be read',
};

/** "Imported 3 events · 1 already here · 1 repeating · 1 repeating event: first occurrence only (BYSETPOS not read) · ..." */
// What a calendar file held beyond its events: repeating ones, rules read only in part, zones assumed, flagged text,
// events left out
const fileParts = (s, zone) => {
  const parts = [];
  if (s.repeating) parts.push(`${s.repeating} repeating`);
  if (s.firstOnly)
    parts.push(
      `${plural(s.firstOnly, 'repeating event', 'repeating events')}: first occurrence only${
        s.unsupported?.length ? ` (${s.unsupported.join(', ')} not read)` : ''
      }`
    );
  if (s.zonesAssumed)
    parts.push(`${plural(s.zonesAssumed, 'time', 'times')} without a known zone read in ${zone}`);
  if (s.flagged) parts.push(`${s.flagged} flagged`);
  for (const [reason, n] of Object.entries(s.skipped || {})) {
    parts.push(`${n} skipped (${SKIPPED[reason] || reason})`);
  }
  return parts;
};

export const importSummary = s => {
  const parts = [`Imported ${plural(s.imported, 'event', 'events')}`];
  if (s.duplicates) parts.push(`${s.duplicates} already here`);
  parts.push(...fileParts(s, s.zone));
  if (s.truncated) parts.push('stopped at the event limit');
  return parts.join(' · ');
};

// A subscription's fetch: how many events it holds now, and the same notes as an import
export const subscriptionSummary = (s, zone) =>
  [
    plural(s.events, 'event', 'events'),
    ...fileParts(s, zone),
    ...(s.truncated ? ['not every event read'] : []),
  ].join(' · ');

// How often a subscription may be checked (the server's intervals; none shorter than an hour)
export const EVERY_LABELS = {
  hourly: 'Hourly',
  '6h': 'Every 6 hours',
  daily: 'Daily',
  weekly: 'Weekly',
};

// A moment as "Tue 15 Dec, 14:00" in the owner's zone
export const momentIn = (iso, zone) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date(iso))
    .replace(/^(\w+),? /, '$1 ')
    .replace(/ at /, ', ');

// When a subscription is next checked, or why it is not: { schedule, last, failed }
export const subscriptionStatus = (sub, { zone, job }) => {
  const schedule = !sub.every
    ? 'Refreshed only when you press Refresh'
    : job && !job.enabled
      ? `Set to refresh ${EVERY_LABELS[sub.every].toLowerCase()}, but the job is paused under Settings › Jobs`
      : `Refreshes ${EVERY_LABELS[sub.every].toLowerCase()}, next after ${momentIn(sub.nextAt, zone)}${
          sub.failures
            ? ` (later than usual after ${plural(sub.failures, 'failure', 'failures')})`
            : ''
        }`;
  const r = sub.lastResult;
  const last = !r
    ? null
    : r.ok
      ? `Last refreshed ${momentIn(r.at, zone)}: ${subscriptionSummary(r, zone)}`
      : `Last refresh failed ${momentIn(r.at, zone)}: ${r.message}`;
  return { schedule, last, failed: Boolean(r && !r.ok) };
};

// Repeat choices. Weekday codes are iCalendar's (MO, TU, ...); the server checks every rule again.
const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const LONG = {
  SU: 'Sunday',
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
};
const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

/** The weekday toggles, Monday first: [code, short label] */
export const WEEKDAY_CHOICES = [
  ['MO', 'Mon'],
  ['TU', 'Tue'],
  ['WE', 'Wed'],
  ['TH', 'Thu'],
  ['FR', 'Fri'],
  ['SA', 'Sat'],
  ['SU', 'Sun'],
];

// A 'YYYY-MM-DD' date's day of the month, weekday code, which one of that weekday in the month it is, and whether it
// is the last one; null for no date
const dateFacts = date => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    day,
    code: CODES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()],
    nth: Math.ceil(day / 7),
    last: day + 7 > daysInMonth,
  };
};

/** The weekday code (MO, TU, ...) of a 'YYYY-MM-DD' date, or null */
export const weekdayCode = date => dateFacts(date)?.code || null;

/** The monthly choices a first date offers: on its day, on its nth weekday, and on the last weekday when it is one */
export const monthlyChoices = date => {
  const f = dateFacts(date);
  if (!f) return [{ value: 'day', label: 'On the same day each month' }];
  const choices = [
    { value: 'day', label: `On day ${f.day}` },
    { value: 'nth', label: `On the ${ORDINALS[f.nth]} ${LONG[f.code]}` },
  ];
  if (f.last) choices.push({ value: 'last', label: `On the last ${LONG[f.code]}` });
  return choices;
};

const NO_REPEAT = {
  repeat: 'none',
  interval: '1',
  weekdays: [],
  monthly: 'day',
  ends: 'never',
  until: '',
  count: '10',
  custom: null,
};

/**
 * The repeat choices for a stored rule and its first date. A rule the choices cannot show (one from a calendar file,
 * such as "the fourth Thursday of November") is kept as it is, as 'custom', unless the owner picks another.
 */
export const repeatFields = (rule, date) => {
  if (!rule) return NO_REPEAT;
  const base = {
    ...NO_REPEAT,
    interval: String(rule.interval),
    ends: rule.count ? 'count' : rule.until ? 'until' : 'never',
    until: rule.until || '',
    count: rule.count ? String(rule.count) : '10',
  };
  const custom = { ...base, repeat: 'custom', custom: rule };
  if (
    rule.byMonth.length ||
    rule.byMonthDay.length ||
    rule.wkst !== 'MO' ||
    (rule.count && rule.until)
  )
    return custom;
  const plain = rule.byDay.every(d => CODES.includes(d));
  if (rule.freq === 'DAILY') return rule.byDay.length ? custom : { ...base, repeat: 'DAILY' };
  if (rule.freq === 'WEEKLY')
    return plain ? { ...base, repeat: 'WEEKLY', weekdays: rule.byDay } : custom;
  if (rule.freq === 'YEARLY') return rule.byDay.length ? custom : { ...base, repeat: 'YEARLY' };
  if (!rule.byDay.length) return { ...base, repeat: 'MONTHLY', monthly: 'day' };
  const f = dateFacts(date);
  if (f && rule.byDay.length === 1 && rule.byDay[0] === `${f.nth}${f.code}`)
    return { ...base, repeat: 'MONTHLY', monthly: 'nth' };
  if (f?.last && rule.byDay.length === 1 && rule.byDay[0] === `-1${f.code}`)
    return { ...base, repeat: 'MONTHLY', monthly: 'last' };
  return custom;
};

/** The rule the form's repeat choices make, or null when it does not repeat */
export const repeatBody = f => {
  if (f.repeat === 'none') return null;
  if (f.repeat === 'custom') return f.custom;
  const rule = { freq: f.repeat, interval: Number(f.interval) || 1 };
  const facts = dateFacts(f.date);
  if (f.repeat === 'WEEKLY')
    rule.byDay = f.weekdays.length ? f.weekdays : facts ? [facts.code] : [];
  if (f.repeat === 'MONTHLY' && facts && f.monthly !== 'day')
    rule.byDay = [f.monthly === 'last' ? `-1${facts.code}` : `${facts.nth}${facts.code}`];
  if (f.ends === 'until') rule.until = f.until || null;
  if (f.ends === 'count') rule.count = Number(f.count) || 1;
  return rule;
};

/** The form's fields for a new event, or for editing `event` (its own local date and time, in its own zone) */
export const formFields = (event, zone) =>
  event
    ? {
        title: event.title,
        notes: event.notes || '',
        allDay: event.allDay,
        timeZone: event.timeZone || zone,
        ...event.local,
        ...repeatFields(event.repeat, event.local.date),
      }
    : {
        title: '',
        notes: '',
        allDay: false,
        date: '',
        time: '',
        endDate: '',
        endTime: '',
        timeZone: zone,
        ...NO_REPEAT,
      };

/** What the form sends: only the fields that apply */
export const formBody = f =>
  f.allDay
    ? {
        title: f.title,
        notes: f.notes,
        allDay: true,
        date: f.date,
        endDate: f.endDate || null,
        repeat: repeatBody(f),
      }
    : {
        title: f.title,
        notes: f.notes,
        allDay: false,
        date: f.date,
        time: f.time,
        endDate: f.endTime && f.endDate ? f.endDate : null,
        endTime: f.endTime || null,
        timeZone: f.timeZone,
        repeat: repeatBody(f),
      };
