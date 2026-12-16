# 0034. Calendar subscriptions are a read-only layer, fetched on the owner's say, behind an address kept as a secret

**Status:** Accepted

## Context

The calendar plugin ([#393](https://github.com/ClawedCode/void-server/issues/393)) only knew events the owner typed or imported from a file. Most people's appointments live in calendars someone else keeps (work, school, a club), published as an ICS address that changes over time ([#395](https://github.com/ClawedCode/void-server/issues/395)). Following one means three things the plugin did not do: it fetches from the web, it holds text it can be told to replace, and it stores an address that is usually a credential (a private ICS link carries its own access token, and anyone holding it reads the calendar).

## Decision

**Owner-added only, fetched only on their say.** A subscription exists only when the owner adds its address on the Calendar page; no address is ever taken from a calendar file or anywhere else. It is fetched once when added (and kept only when that works), when the owner presses Refresh, and on a schedule only after they pick one: hourly, every 6 hours, daily or weekly. Nothing shorter than an hour. One scheduler job (`void-plugin-calendar:subscriptions`, Settings › Jobs) refreshes the due ones, at most 10 a run, 2 s apart, backing off after failures, as [ADR 0035](0035-knowledge-sources-refresh-on-an-opt-in-schedule.md) does for knowledge sources.

**Through the `web` capability, held to the address's host.** Every fetch is the SSRF-safe one (public hosts on default ports, checked after DNS and on each redirect), with redirects held to the address's own host, at most 1 MiB within 20 s, then the same defensive parser and the same cleaning and injection checks as an imported file. A flagged event is shown but never offered to chat and never remembered.

**A read-only layer per subscription, replaced on refresh, keyed by UID.** Its events are kept apart from the owner's (one file per subscription) and cannot be edited, skipped or deleted, only remembered; a refresh replaces the whole layer. An event's id derives from the address and its UID, so a refresh, or removing and adding the calendar again, keeps the id, which occurrences became memories and the deterministic memory id: remembering stays one click per passed event, and never twice. Export holds only the owner's own events. Unsubscribing drops the layer and the address; memories made from its events stay, as the memory is append-only.

**The address is a secret.** It is stored through the `secrets` capability (encrypted, `data/secrets.json`, 0600, registered with the log scrubber), fetched with the web capability's `secretUrl` flag so the request log names only the host, and never logged, audited or returned. The page and the API see its host and its last four characters; the plugin's own files keep those and a hash (to refuse the same address twice), never the address.

## Consequences

- The server now reaches a host the owner named, on its own, but only at an interval they chose, and every fetch shows on the subscription's card, under Settings › Jobs and in the audit log (by host, never by address).
- A calendar's owner can change or remove what the layer shows at the next refresh; what the owner remembered stays, marked as someone else's text (`calendar-import`).
- The owner can see the address only where they keep it themselves; to change it, they unsubscribe and add the new one.
- The `web` capability gains `secretUrl` for any plugin whose addresses are credentials.

Sources: [#395](https://github.com/ClawedCode/void-server/issues/395), [plugins/void-plugin-calendar/README.md](../../plugins/void-plugin-calendar/README.md#subscriptions), `plugins/void-plugin-calendar/server/subscriptions.js`, [PLUGINS.md](../PLUGINS.md#web-pages-web-capability), [SECURITY.md](../SECURITY.md#named-secrets).
