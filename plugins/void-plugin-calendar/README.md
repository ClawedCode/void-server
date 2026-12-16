# Calendar plugin

Your events, kept on this server: a title, a time with its time zone, and notes if you want them. Chat sees the coming week when you talk about time; an event that has passed becomes a memory when you choose, never on its own; calendar files (`.ics`) come in and go out.

Ships with void-server, mounted at `/calendar` (nav **Calendar**). Capability: `chatContext`.

## Events and time zones

- **Timed events** are entered as a local date and time in a named time zone (the zone picker defaults to yours) and stored as the instant they happen together with that zone. A meeting set for 09:00 in New York stays 09:00 in New York when you change your own zone or travel; the page shows it in your zone and, when the two differ, in its own as well.
- **All-day events** are dates, not instants: a first and an inclusive last day, read in your zone.
- **Your time zone** (top of the page) is where the server reads labels, all-day events, "has it passed" and chat's "now". It starts as the server's zone; **Use this browser's zone** sets it to the zone the page is viewed in. Zone names are IANA names (`Europe/Berlin`), checked against the server's time zone data.
- A local time that a daylight-saving change skips (02:30 on a spring-forward night) is moved forward by the gap; one that happens twice (01:30 on a fall-back night) is the first of the two.
- At most 5,000 events; an event spans at most 366 days; titles at most 200 characters, notes 2,000.

## Repeating events

An event can repeat. On the page the choices are simple: every day, every week (on the weekdays you pick, the first date's by default), every month (on its day, on its nth weekday such as the third Wednesday, or on the last such weekday), or every year; every how many days, weeks, months or years; and whether it never ends, ends on a date or after a number of times. A calendar file can bring more, within a bounded subset of iCalendar's `RRULE`: `FREQ` `DAILY`, `WEEKLY`, `MONTHLY` or `YEARLY`, `INTERVAL` (up to 1,000), `COUNT` (up to 5,000) or `UNTIL`, `BYDAY` (with an ordinal such as `-1FR` in monthly and yearly rules), `BYMONTH` in yearly rules, `BYMONTHDAY` in monthly ones, and `WKST`. Editing such an event keeps its rule ("As imported") unless you pick another.

- **Time stays put.** The rule runs on calendar dates; each occurrence is the event's own wall-clock time on its date, in the event's own zone. A Monday 09:00 meeting in Berlin is 09:00 in Berlin before and after the clocks change, and lasts as long as the first one. A time that a daylight-saving change skips or repeats is handled as for any event (moved forward by the gap; the first of the two). A monthly event on the 31st skips the months without one; a yearly one on 29 February happens in leap years. As in iCalendar, the first date is always an occurrence, even when it is not one of the rule's weekdays.
- **Only a window is expanded.** Nothing is stored per occurrence. The page lists occurrences from 31 days back to 31 days ahead (the soonest 2,000 in all) and every repeating event under **Repeating**, with how it repeats and its next occurrence (the soonest to start, a changed one included); chat gets the occurrences of its 7 days (the soonest 500; flagged events are left out before anything is expanded). An old daily rule costs the same as a new one. The work is bounded: one request walks at most 100,000 rule periods (days, weeks, months or years) across all events (chat 20,000), one event at most 20,000, and a rule that makes nothing in 120 periods in a row is taken to make no more (no rule that can still match leaves such a gap). When a request runs out, the page says so and shows the next occurrences it could not work out as such, never as ended.
- **One occurrence at a time.** **Skip** (on an upcoming occurrence) leaves one date out; **Bring back skipped** under Repeating returns them. Occurrences a calendar file changed (`RECURRENCE-ID`: another time, title or notes) are shown changed, marked **Changed**. Changing an event's date, times or rule applies to every occurrence and drops its skipped and changed occurrences, which belonged to the old dates; which occurrences became memories is kept. **Delete** deletes every occurrence.

## Chat

The `upcoming` provider offers chat the events of the next 7 days (each occurrence of a repeating event counts as one), at most 8, as titles and times in your zone, never notes. It answers only when the message is about time (today, tomorrow, this week, a weekday, a clock time, schedule, meeting, plans and similar words) or names one of those events, so a chat about something else is not handed your schedule. It fits within 200 tokens of the shared plugin-context budget, and the server wraps it as untrusted plugin data like any plugin context. Turn it off on **Plugins › Connections**. Imported events (or changed occurrences) whose text looks like instructions to a model are never offered (see Import).

## Remembering an event

Once an event is over, **Remember** (the bookmark button) turns it into a memory with one click: its title (and notes) as the text, "Calendar event: <when> (<zone>)" as the context, dated when the event started, tagged `calendar` and `event`, in the shared scope like any memory you write. Nothing becomes a memory on its own, and an event that has not ended yet (or a flagged one) cannot.

- **An event you entered** is your own text: one click, source `calendar`.
- **An event from a calendar file** is someone else's text, even after you edit it. Remember first shows the exact text the memory will hold (the card shortens long notes) and asks; the text passes core's plugin-text neutralisation (`ctx.lib.neutralizeText`: marker brackets, control characters, secrets, template and citation-label syntax), and the memory gets the source `calendar-import`. Like a peer's or a web page's memory, recall marks it as untrusted data and it is never exported to peers as this server's own (see [docs/MEMORIES.md](../../docs/MEMORIES.md#memories-from-someone-else)).

A repeating event becomes memories one occurrence at a time: Remember is on each passed occurrence, the memory is dated when that occurrence happened, and its context says it is one occurrence of a repeating event and how it repeats.

The memory's id is fixed per event (`mem_cal_` and the event's id), or per event and occurrence date for a repeating event (`mem_cal_<id>_20261214`), so clicking twice, or on two devices, cannot make two memories. The plugin has no memory capability of its own: the page asks the plugin what the memory is (`GET /events/:id/memory`), stores it through the core memory API as the owner, then records the memory id on the event. Deleting the event later leaves the memory; deleting the memory leaves the event marked **Remembered**.

## Import and export

**Import .ics** reads a calendar file (at most 1 MiB, 1,000 events per file, 10 imports a minute):

- Events with a date become all-day events (the file's exclusive end date becomes an inclusive last day); events with a time in UTC are read as such; a `TZID` the runtime knows (aliases and a leading `/` included) is used as the event's zone. A zone it does not know (a Windows name, a custom `VTIMEZONE`) and a time without a zone are read in your zone, and the summary says how many. `VTIMEZONE` definitions in the file are not read.
- A repeating event (`RRULE`) within the subset above keeps its rule, its skipped dates (`EXDATE`) and its changed occurrences (another `VEVENT` with the same `UID` and a `RECURRENCE-ID`; a cancelled one becomes a skipped date), each keyed by the date the occurrence would have started on. A rule outside the subset (`BYSETPOS`, `BYWEEKNO`, `BYYEARDAY`, hourly and finer, `RDATE`, `EXRULE`, a second `RRULE`, a `RANGE` on a changed occurrence) imports the event as its first occurrence only, and the summary counts it and names the parts it did not read. A changed occurrence whose series is not in the file (or was kept as its first occurrence), cancelled events and events without a readable start are skipped with the reason.
- An event already here (same `UID`, or same title and start when the file has no `UID`) is not added again, so importing a file twice, or importing an export, adds nothing.
- Text passes core's plugin-text neutralisation and is then cleaned (hidden and control characters, CRs included, out; template braces broken). An imported event whose title or notes show prompt-injection signals is marked **Flagged**: it is not offered to chat and cannot be remembered until you edit it (your edit makes it your text). A changed occurrence's text is checked on its own: that occurrence alone is flagged.
- The file is parsed line by line within those bounds; a malformed line skips its event, never the file. Something that is not a calendar file, nests components more than 8 deep or closes them out of order is refused (422).

**Export .ics** downloads every event as `void-calendar.ics`: timed events in UTC with `X-VOID-TIMEZONE` naming the zone they were entered in (read back by an import here), all-day events as dates, each with its `UID`. A repeating timed event is written in its own zone (`DTSTART;TZID=Europe/Berlin:...`), with a `VTIMEZONE` built from the server's zone data (each run of years with the same daylight-saving rule as one yearly rule), so other calendars keep its wall-clock time too (the definitions start two years back, or at the event's first year if later, and are kept once built); its `RRULE` (a timed event's `UNTIL` in UTC), `EXDATE` and changed occurrences go with it.

Remote calendar subscriptions (a URL fetched on a schedule) are not part of this plugin.

## Routes

All owner-only, under `/api/calendar`.

| Route | What |
|-------|------|
| `GET /events` | `{ settings, events, series, windowDays, capped }`: every one-off event and the occurrences of repeating ones from 31 days back to 31 days ahead, soonest first, with `when` (in your zone), `ownWhen` (in the event's zone, when it differs), `day`, `passed`, `ongoing`, `local` (its own date and times, for editing; an occurrence's are its series'), and for an occurrence `occurrence` (its date), `changed`, `repeat` and `repeatLabel`; `series` is every repeating event with `next`, `skipped`, `changes` and `rememberedCount`; `capped` when the 2,000 occurrences ran out |
| `POST /events` | Add one: `{ title, notes?, allDay, date, time?, endDate?, endTime?, timeZone?, repeat? }` (`time` required unless `allDay`; `timeZone` defaults to yours; `repeat`: `{ freq, interval?, byDay?, byMonth?, byMonthDay?, wkst?, count?, until? }` with `until` a date, or null) |
| `PUT /events/:id` | Change one (the same fields; a repeating event's skipped and changed occurrences are dropped when its times or rule change) |
| `DELETE /events/:id` | Delete one, every occurrence of a repeating one (memories stay) |
| `POST /events/:id/skip` | `{ on }`: skip the occurrence on date `on` (404 when it has none that day) |
| `DELETE /events/:id/skipped` | Bring back every skipped occurrence |
| `PUT /settings` | `{ timeZone }` |
| `POST /import` | `{ ics }` (the file's text) → `{ imported, duplicates, flagged, repeating, firstOnly, unsupported, skipped: { reason: count }, zonesAssumed, truncated, zone }` |
| `GET /export.ics` | Every event as a calendar file |
| `GET /events/:id/memory` | `?on=` (a repeating event's occurrence date): the memory a passed event or occurrence becomes (409 not over yet or already remembered, 422 flagged, 404 no occurrence that day) |
| `POST /events/:id/remembered` | `{ memoryId, on? }`: record that it became that memory (must be its fixed id; refused like the request above for an event not over yet or flagged) |

Audited: `plugin.calendar.event.create` and `.update` (event id, all-day, the rule's frequency; an update also how many skipped and changed occurrences it dropped), `.delete`, `.skip` (event id and date), `.unskip` (count), `.remember` (event id, the memory id, and the occurrence date), `.import` (counts), `.export` (count) and `.settings` (changed keys). Never titles or notes.

## Data

`data/void-plugin-calendar/events.json` (0600): `{ version: 1, settings: { timeZone }, events: [...] }`; a repeating event also holds its rule, skipped dates, changed occurrences and remembered occurrences. See [docs/DATA.md](../../docs/DATA.md#calendar-plugin-datavoid-plugin-calendar).

## Tests

`plugins/void-plugin-calendar/tests/`: time zones (gaps, overlaps, aliases), repeating events (a weekly event across both daylight-saving changes in two zones, the 31st of the month, ordinals, intervals, COUNT and UNTIL, exceptions and changed occurrences, bounds), the iCalendar parser and writer (round trip with rules and `VTIMEZONE`, hostile input, folding), the routes end to end with a fixed clock (chat gating, import flagging, skipping, remembering once per occurrence), hostile files that must stay cheap (5,000 rules that never match, 400 zones from 1900, flagged events crowding chat) and the page's helpers. Run with `npm run test:unit`.
