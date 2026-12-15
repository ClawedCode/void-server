// The Calendar page's pure helpers: grouping, the import summary and the empty event form. All time zone work is
// done by the server (labels arrive ready, in the owner's zone).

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
  'recurrence-override': 'changed occurrences of a repeating event',
  'no-start': 'without a start',
  'bad-date': 'with a date that could not be read',
  malformed: 'with lines that could not be read',
};

/** "Imported 3 events · 1 already here · 1 repeating event: only its first occurrence · ..." */
export const importSummary = s => {
  const parts = [`Imported ${plural(s.imported, 'event', 'events')}`];
  if (s.duplicates) parts.push(`${s.duplicates} already here`);
  if (s.recurring)
    parts.push(
      `${plural(s.recurring, 'repeating event', 'repeating events')}: first occurrence only`
    );
  if (s.zonesAssumed)
    parts.push(`${plural(s.zonesAssumed, 'time', 'times')} without a known zone read in ${s.zone}`);
  if (s.flagged) parts.push(`${s.flagged} flagged`);
  for (const [reason, n] of Object.entries(s.skipped || {})) {
    parts.push(`${n} skipped (${SKIPPED[reason] || reason})`);
  }
  if (s.truncated) parts.push('stopped at the event limit');
  return parts.join(' · ');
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
      };
