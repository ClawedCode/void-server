// VTIMEZONE components for export, built from the runtime's zone data (Intl). A repeating timed event is exported in
// its own zone (DTSTART;TZID=Europe/Berlin:20261216T090000) so another calendar keeps its wall-clock time across
// daylight-saving changes, and RFC 5545 asks for a VTIMEZONE for every TZID used. Each year's offset changes are found
// by sampling the zone once a week and narrowing to the second (two changes within one week, which no zone has made
// in recent decades, would be missed); runs of consecutive years whose changes follow the same yearly rule (month, nth
// or last weekday, local time, offsets) become one observance with an RRULE, and a change that follows no rule is
// listed by itself. At most 100 years are read; each finished definition is kept per zone and years.
const time = require('./time')

const { DAY_MS } = time
const MAX_YEARS = 100
const STEP_MS = 7 * DAY_MS
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** The zone's offset from UTC at instant `ms`, in ms (wall clock minus UTC) */
const offsetAt = (ms, zone) => {
  const p = time.partsAt(ms, zone)
  const at = Math.floor(ms / 1000) * 1000
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at
}

// The offset changes in a year: [{ at (the first instant of the new offset), from, to }]
const cache = new Map()
function changesIn (zone, year) {
  const key = `${zone}|${year}`
  if (cache.has(key)) return cache.get(key)
  const changes = []
  const end = Date.UTC(year + 1, 0, 1)
  let at = Date.UTC(year, 0, 1)
  let off = offsetAt(at, zone)
  while (at < end) {
    const next = Math.min(at + STEP_MS, end)
    const nextOff = offsetAt(next, zone)
    if (nextOff !== off) {
      let [lo, hi] = [at, next]
      while (hi - lo > 1000) {
        const mid = lo + Math.floor((hi - lo) / 2000) * 1000
        if (offsetAt(mid, zone) === off) lo = mid
        else hi = mid
      }
      changes.push({ at: hi, from: off, to: offsetAt(hi, zone) })
    }
    at = next
    off = nextOff
  }
  if (cache.size > 2000) cache.clear()
  cache.set(key, changes)
  return changes
}

const { pad, utcStamp } = time
const offsetText = (ms) => {
  const s = Math.round(Math.abs(ms) / 1000)
  return `${ms < 0 ? '-' : '+'}${pad(Math.floor(s / 3600))}${pad(Math.floor(s / 60) % 60)}${s % 60 ? pad(s % 60) : ''}`
}
// Local wall-clock fields of a UTC-based ms value
const wall = (ms) => { const d = new Date(ms); return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay(), hms: `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}` } }
const localStamp = (f) => `${pad(f.year, 4)}${pad(f.month)}${pad(f.day)}T${f.hms}`

// A change as a yearly rule could describe it: month, weekday, which ones of the month it may be (nth, or last),
// local time of the onset (in the offset before it) and the offsets
function signature ({ at, from, to }) {
  const f = wall(at + from)
  const dim = new Date(Date.UTC(f.year, f.month, 0)).getUTCDate()
  const ords = [Math.ceil(f.day / 7)]
  if (f.day > dim - 7) ords.push(-1)
  return { key: `${to > from ? 'DAYLIGHT' : 'STANDARD'}|${f.month}|${f.weekday}|${f.hms}|${from}|${to}`, kind: to > from ? 'DAYLIGHT' : 'STANDARD', local: f, ords, at, from, to }
}

const built = new Map()
/**
 * The VTIMEZONE lines for `zone`, covering `firstYear` to `lastYear` (the last run of yearly changes is left open,
 * so later years follow it)
 */
function vtimezone (zone, { firstYear, lastYear }) {
  const key = `${zone}|${firstYear}|${lastYear}`
  if (!built.has(key)) {
    if (built.size > 1000) built.clear()
    built.set(key, build(zone, { firstYear, lastYear }))
  }
  return built.get(key)
}

function build (zone, { firstYear, lastYear }) {
  const from = Math.max(firstYear, lastYear - MAX_YEARS + 1)
  const runs = []
  let open = []
  for (let year = from; year <= lastYear; year++) {
    const next = []
    for (const change of changesIn(zone, year)) {
      const sig = signature(change)
      const run = open.find(r => r.key === sig.key && r.ords.some(o => sig.ords.includes(o)) && !next.includes(r))
      if (run) {
        run.ords = run.ords.filter(o => sig.ords.includes(o))
        run.last = sig
        run.lastYear = year
        next.push(run)
      } else {
        const fresh = { key: sig.key, kind: sig.kind, first: sig, last: sig, ords: sig.ords, lastYear: year }
        runs.push(fresh)
        next.push(fresh)
      }
    }
    open = next
  }

  // What the zone observes from the start of the first year, before its first change
  const start = Date.UTC(from, 0, 1)
  const initial = offsetAt(start, zone)
  const daylight = changesIn(zone, from).some(c => c.from === initial && c.to < initial)
  const lines = ['BEGIN:VTIMEZONE', `TZID:${zone}`]
  const component = (kind, dtstart, offFrom, offTo, rrule) => {
    lines.push(`BEGIN:${kind}`, `DTSTART:${dtstart}`)
    if (rrule) lines.push(`RRULE:${rrule}`)
    lines.push(`TZOFFSETFROM:${offsetText(offFrom)}`, `TZOFFSETTO:${offsetText(offTo)}`, `END:${kind}`)
  }
  component(daylight ? 'DAYLIGHT' : 'STANDARD', `${pad(from, 4)}0101T000000`, initial, initial)
  for (const run of runs) {
    const { first, last } = run
    if (run.first === run.last) {
      component(run.kind, localStamp(first.local), first.from, first.to)
      continue
    }
    const ord = run.ords.includes(-1) ? -1 : run.ords[0]
    const until = run.lastYear < lastYear ? `;UNTIL=${utcStamp(last.at)}` : ''
    component(run.kind, localStamp(first.local), first.from, first.to, `FREQ=YEARLY;BYMONTH=${first.local.month};BYDAY=${ord}${DAYS[first.local.weekday]}${until}`)
  }
  lines.push('END:VTIMEZONE')
  return lines
}

module.exports = { vtimezone }
