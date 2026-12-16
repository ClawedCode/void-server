# 0035. Knowledge sources refresh on an opt-in, per-source schedule through one bounded job

**Status:** Accepted (amends [ADR 0029](0029-reference-knowledge-in-the-plugins-own-memory-scope.md): a source the owner sets to be checked is fetched without a click)

## Context

[ADR 0029](0029-reference-knowledge-in-the-plugins-own-memory-scope.md) stored each refresh of a reference source as a new revision, so the memory learns how an article evolved, but only fetched when the owner added or refreshed a source. The memory then learns that history only as often as someone remembers to press refresh ([#384](https://github.com/ClawedCode/void-server/issues/384)). Fetching on a timer is the step ADR 0029 kept out: it makes the server reach the web on its own, and an unbounded version (short intervals, every source at once, retrying a dead page every hour) would be the background crawling the plugin promised not to do.

## Decision

**Off by default, per source, whole days only.** A source is fetched on a schedule only after the owner picks `daily`, `weekly` or `monthly` for it on its card on the Knowledge page. Nothing shorter than a day: an article worth tracking does not need more, and a reference memory is not a feed. The card says when the next check is ("Checks weekly, next on …") and why one will not happen (archived, or the job paused).

**One job, owned by the scheduler.** The plugin declares the `schedule` capability and registers one job, `void-plugin-knowledge:refresh`, every hour. Each run refreshes the sources that are due, oldest first, one at a time with 3 s between them, at most 20 a run. The setting, next time and failures live on the source in the plugin's ledger; the job's own toggle under Settings › Jobs pauses all of them at once. One job instead of one per source keeps Settings › Jobs readable and puts the bound in one place. Through the scheduler the job never overlaps itself (also across a restart), is removed when the plugin is disabled (its run is signalled and stops after the source in hand) and is drained on shutdown.

**A scheduled refresh is the refresh.** It calls the same ingest as the button, under the same lock, so two refreshes never overlap, the fetched text gets exactly the same cleaning, injection checks and `web` source, and the result is the same append-only revision with supersession links. It is audited as `plugin.knowledge.source.refresh` like a manual one, with `scheduled: true` and the system as actor.

**Spread out and polite.** Each next check is the last check plus the interval plus a random delay of up to a tenth of the interval, so sources set together drift apart. A Wikipedia source first asks the REST API for its current revision id (`/bare`, a few hundred bytes) and downloads the article only when that id is new or a passage memory is missing; the button gains the same check. A run stays well inside the `web` capability's 60 fetches a minute; a 429 from it or from the site itself, or a disconnected memory graph, ends the run without counting against any source.

**A failing source backs off and says so.** A failed scheduled refresh waits twice the interval before the next try, then four times and so on, at most 60 days, and the card shows the last error. Any successful refresh, or setting the interval again, clears it. Archived sources are not checked.

## Consequences

- The server can now fetch from the web without a click, but only for sources the owner chose, at an interval they chose, and every fetch is visible: on the card, under Settings › Jobs and in the audit log.
- An install with many daily sources may take more than a day to get through them (at most 20 an hour); the oldest due source always goes first, so none starves.
- The manual refresh of an unchanged Wikipedia article is now one small request instead of a full download; a changed one costs one extra small request.
- Other plugins that need per-item schedules can follow the same shape: one scheduler job, per-item state in the plugin's own data.

Sources: [#384](https://github.com/ClawedCode/void-server/issues/384), [plugins/void-plugin-knowledge/README.md](../../plugins/void-plugin-knowledge/README.md#scheduled-refresh), `plugins/void-plugin-knowledge/server/scheduled.js`, [PLUGINS.md](../PLUGINS.md#scheduled-jobs-schedule-capability).
