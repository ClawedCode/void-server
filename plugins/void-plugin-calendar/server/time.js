// Time zones, explicitly. A timed event is an instant (UTC) plus the IANA zone it was entered in; an all-day event
// is a calendar date (or a range of dates), which means the same day wherever it is read. Every conversion between
// a wall-clock time in a zone and an instant happens here, with the zone named, using the runtime's time zone data
// (Intl). Nothing reads the process's local zone except defaultZone().
const DAY_MS = 86_400_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME = /^(\d{2}):(\d{2})$/
const MIN_YEAR = 1900
const MAX_YEAR = 2200

// The zones the runtime knows, by their canonical names, plus UTC
const ZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])
const isTimeZone = (tz) => typeof tz === 'string' && ZONES.has(tz)

/**
 * A zone name as a calendar file may spell it (an alias such as Asia/Calcutta, a leading "/"), as its canonical
 * name, or null when the runtime does not know it (a Windows name, a made-up one).
 */
function canonicalZone (name) {
  if (typeof name !== 'string' || !name || name.length > 64) return null
  const trimmed = name.replace(/^\//, '').trim()
  if (ZONES.has(trimmed)) return trimmed
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(trimmed)) return null
  // Intl throws a RangeError for a zone it does not know: the one place a throw is the answer
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone
    return ZONES.has(resolved) ? resolved : null
  } catch {
    return null
  }
}

/** The server's own zone, the default for the owner's setting */
const defaultZone = () => canonicalZone(Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC'

const formatters = new Map()
const formatter = (tz) => {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }))
  }
  return formatters.get(tz)
}

/** The wall-clock fields of instant `ms` in zone `tz`: { year, month (1-12), day, hour, minute, second, weekday (0-6) } */
function partsAt (ms, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map(x => [x.type, x.value]))
  const fields = { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second) }
  return { ...fields, weekday: new Date(Date.UTC(fields.year, fields.month - 1, fields.day)).getUTCDay() }
}

const wallMs = (f) => Date.UTC(f.year, f.month - 1, f.day, f.hour || 0, f.minute || 0, f.second || 0)
const offsetAt = (ms, tz) => wallMs(partsAt(ms, tz)) - Math.floor(ms / 1000) * 1000
const sameWall = (a, b) => ['year', 'month', 'day', 'hour', 'minute', 'second'].every(k => (a[k] || 0) === (b[k] || 0))

/**
 * The instant (ms) of a wall-clock time in a zone. A time that occurs twice (clocks going back) is its first
 * occurrence; a time that does not exist (clocks going forward) moves forward by the gap (02:30 becomes 03:30).
 */
function zonedToInstant (fields, tz) {
  const wall = wallMs(fields)
  const candidates = [...new Set([wall - offsetAt(wall, tz), wall - offsetAt(wall - offsetAt(wall, tz), tz)])]
  const exact = candidates.filter(t => sameWall(partsAt(t, tz), fields))
  return exact.length ? Math.min(...exact) : Math.max(...candidates)
}

const pad = (n, width = 2) => String(n).padStart(width, '0')
const dateString = (f) => `${pad(f.year, 4)}-${pad(f.month)}-${pad(f.day)}`
const timeString = (f) => `${pad(f.hour)}:${pad(f.minute)}`

/** { year, month, day } of a 'YYYY-MM-DD' that is a real date in range, else null */
function parseDate (value) {
  const m = typeof value === 'string' ? DATE.exec(value) : null
  if (!m) return null
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (year < MIN_YEAR || year > MAX_YEAR) return null
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? { year, month, day } : null
}

/** { hour, minute } of an 'HH:MM', else null */
function parseTime (value) {
  const m = typeof value === 'string' ? TIME.exec(value) : null
  if (!m) return null
  const [hour, minute] = [Number(m[1]), Number(m[2])]
  return hour < 24 && minute < 60 ? { hour, minute } : null
}

/** 'YYYY-MM-DD' plus `days` */
const addDays = (date, days) => {
  const f = parseDate(date)
  const d = new Date(Date.UTC(f.year, f.month - 1, f.day) + days * DAY_MS)
  return dateString({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() })
}
const daysBetween = (a, b) => {
  const [x, y] = [parseDate(a), parseDate(b)]
  return Math.round((Date.UTC(y.year, y.month - 1, y.day) - Date.UTC(x.year, x.month - 1, x.day)) / DAY_MS)
}

/** The date of instant `ms` in `tz` */
const dateIn = (ms, tz) => dateString(partsAt(ms, tz))

/** "Wed 16 Dec 2026" for a date */
const dayLabel = (date) => {
  const f = parseDate(date)
  const weekday = new Date(Date.UTC(f.year, f.month - 1, f.day)).getUTCDay()
  return `${WEEKDAYS[weekday]} ${f.day} ${MONTHS[f.month - 1]} ${f.year}`
}

/** An instant as an iCalendar UTC time: 20261216T130000Z */
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

/** "Wed 16 Dec 2026, 14:00" for instant `ms` in `tz` */
const momentLabel = (ms, tz) => `${dayLabel(dateIn(ms, tz))}, ${timeString(partsAt(ms, tz))}`

module.exports = {
  DAY_MS,
  isTimeZone,
  canonicalZone,
  defaultZone,
  partsAt,
  zonedToInstant,
  parseDate,
  parseTime,
  dateString,
  timeString,
  addDays,
  daysBetween,
  dateIn,
  dayLabel,
  momentLabel,
  pad,
  utcStamp
}
