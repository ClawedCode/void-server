# Calendar plugin

Your events, kept on this server: a title, a time with its time zone, and notes if you want them. Chat sees the coming week when you talk about time; an event that has passed becomes a memory when you choose, never on its own; calendar files (`.ics`) come in and go out.

Ships with void-server, mounted at `/calendar` (nav **Calendar**). Capability: `chatContext`.

## Events and time zones

- **Timed events** are entered as a local date and time in a named time zone (the zone picker defaults to yours) and stored as the instant they happen together with that zone. A meeting set for 09:00 in New York stays 09:00 in New York when you change your own zone or travel; the page shows it in your zone and, when the two differ, in its own as well.
- **All-day events** are dates, not instants: a first and an inclusive last day, read in your zone.
- **Your time zone** (top of the page) is where the server reads labels, all-day events, "has it passed" and chat's "now". It starts as the server's zone; **Use this browser's zone** sets it to the zone the page is viewed in. Zone names are IANA names (`Europe/Berlin`), checked against the server's time zone data.
- A local time that a daylight-saving change skips (02:30 on a spring-forward night) is moved forward by the gap; one that happens twice (01:30 on a fall-back night) is the first of the two.
- At most 5,000 events; an event spans at most 366 days; titles at most 200 characters, notes 2,000.

## Chat

The `upcoming` provider offers chat the events of the next 7 days, at most 8, as titles and times in your zone, never notes. It answers only when the message is about time (today, tomorrow, this week, a weekday, a clock time, schedule, meeting, plans and similar words) or names one of those events, so a chat about something else is not handed your schedule. It fits within 200 tokens of the shared plugin-context budget, and the server wraps it as untrusted plugin data like any plugin context. Turn it off on **Plugins › Connections**. Imported events whose text looks like instructions to a model are never offered (see Import).

## Remembering an event

Once an event is over, **Remember** (the bookmark button) turns it into a memory with one click: its title (and notes) as the text, "Calendar event: <when> (<zone>)" as the context, dated when the event started, tagged `calendar` and `event`, in the shared scope like any memory you write. Nothing becomes a memory on its own, and an event that has not ended yet (or a flagged one) cannot.

- **An event you entered** is your own text: one click, source `calendar`.
- **An event from a calendar file** is someone else's text, even after you edit it. Remember first shows the exact text the memory will hold (the card shortens long notes) and asks; the text passes core's plugin-text neutralisation (`ctx.lib.neutralizeText`: marker brackets, control characters, secrets, template and citation-label syntax), and the memory gets the source `calendar-import`. Like a peer's or a web page's memory, recall marks it as untrusted data and it is never exported to peers as this server's own (see [docs/MEMORIES.md](../../docs/MEMORIES.md#memories-from-someone-else)).

The memory's id is fixed per event (`mem_cal_` and the event's id), so clicking twice, or on two devices, cannot make two memories. The plugin has no memory capability of its own: the page asks the plugin what the memory is (`GET /events/:id/memory`), stores it through the core memory API as the owner, then records the memory id on the event. Deleting the event later leaves the memory; deleting the memory leaves the event marked **Remembered**.

## Import and export

**Import .ics** reads a calendar file (at most 1 MiB, 1,000 events per file, 10 imports a minute):

- Events with a date become all-day events (the file's exclusive end date becomes an inclusive last day); events with a time in UTC are read as such; a `TZID` the runtime knows (aliases and a leading `/` included) is used as the event's zone. A zone it does not know (a Windows name, a custom `VTIMEZONE`) and a time without a zone are read in your zone, and the summary says how many. `VTIMEZONE` definitions in the file are not read.
- A repeating event (`RRULE`) is imported as its first occurrence only, and counted; changed occurrences (`RECURRENCE-ID`) and cancelled events are skipped; an event without a readable start is skipped with the reason.
- An event already here (same `UID`, or same title and start when the file has no `UID`) is not added again, so importing a file twice, or importing an export, adds nothing.
- Text passes core's plugin-text neutralisation and is then cleaned (hidden and control characters, CRs included, out; template braces broken). An imported event whose title or notes show prompt-injection signals is marked **Flagged**: it is not offered to chat and cannot be remembered until you edit it (your edit makes it your text).
- The file is parsed line by line within those bounds; a malformed line skips its event, never the file. Something that is not a calendar file, nests components more than 8 deep or closes them out of order is refused (422).

**Export .ics** downloads every event as `void-calendar.ics`: timed events in UTC with `X-VOID-TIMEZONE` naming the zone they were entered in (read back by an import here), all-day events as dates, each with its `UID`.

Remote calendar subscriptions (a URL fetched on a schedule) are not part of this plugin.

## Routes

All owner-only, under `/api/calendar`.

| Route | What |
|-------|------|
| `GET /events` | `{ settings, events }`: every event, soonest first, with `when` (in your zone), `ownWhen` (in the event's zone, when it differs), `day`, `passed`, `ongoing` and `local` (its own date and times, for editing) |
| `POST /events` | Add one: `{ title, notes?, allDay, date, time?, endDate?, endTime?, timeZone? }` (`time` required unless `allDay`; `timeZone` defaults to yours) |
| `PUT /events/:id` | Change one (the same fields) |
| `DELETE /events/:id` | Delete one (its memory, if any, stays) |
| `PUT /settings` | `{ timeZone }` |
| `POST /import` | `{ ics }` (the file's text) → `{ imported, duplicates, flagged, skipped: { reason: count }, recurring, zonesAssumed, truncated, zone }` |
| `GET /export.ics` | Every event as a calendar file |
| `GET /events/:id/memory` | The memory a passed event becomes (409 not over yet or already remembered, 422 flagged) |
| `POST /events/:id/remembered` | `{ memoryId }`: record that it became that memory (must be its fixed id; refused like the request above for an event not over yet or flagged) |

Audited: `plugin.calendar.event.create`, `.update`, `.delete`, `.remember` (event id, and the memory id), `.import` (counts), `.export` (count) and `.settings` (changed keys). Never titles or notes.

## Data

`data/void-plugin-calendar/events.json` (0600): `{ version: 1, settings: { timeZone }, events: [...] }`. See [docs/DATA.md](../../docs/DATA.md#calendar-plugin-datavoid-plugin-calendar).

## Tests

`plugins/void-plugin-calendar/tests/`: time zones (gaps, overlaps, aliases), the iCalendar parser and writer (round trip, hostile input, folding), the routes end to end with a fixed clock (chat gating, import flagging, remembering once) and the page's helpers. Run with `npm run test:unit`.
