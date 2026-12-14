# void-plugin-discord

A presence bot for a Discord server you run, with your own bot token. It answers when someone addresses it in channels you allowlist and, if you allow it, now and then says something unprompted. A core plugin mounted at `/discord` (API at `/api/discord`, owner-only).

It is off, in dry run and blind by default: until you turn it on, set a token and allowlist channels, it connects to nothing and sees nothing.

## Setting it up

1. **Create a bot** in the Discord Developer Portal (Applications › New Application › Bot). Under *Privileged Gateway Intents* turn on **Message Content**. Invite it to your server with the `bot` scope and the *Send Messages* and *Read Message History* permissions.
2. **Token**: on the plugin page (Overview › Bot token) paste the bot token. It is stored encrypted in the secrets store as `void-plugin-discord/DISCORD_BOT_TOKEN` and is never shown again or logged; you can replace or delete it.
3. **Allowlist**: under Channels enter your server id and the channel ids (Discord › Settings › Advanced › Developer Mode, then right-click › Copy ID). Messages anywhere else, and direct messages, are dropped before anything looks at them.
4. **Turn it on** (Overview). The status banner says *Connected as …*, or why not: *no bot token*, *bot is off*, a refused token, a missing Message Content intent.
5. **Watch the outbox.** In dry run (the default) replies go to the Outbox tab instead of Discord. When they look right, switch dry run off; the page asks you to type `live` first.

The bot needs a working AI preset (Settings › AI); it uses the `medium` model to draft and the `light` model for its guardian checks. If the preset is unavailable it stays silent.

## How it decides

For every message in an allowlisted channel: drop the bot's own, other bots' and blocked people's messages; drop blocked message fingerprints; archive messages that don't address it (a mention, a reply to the bot, or its name at the start) as `seen`; check the message for prompt-injection signals; take a token from the channel and global rate-limit buckets; ask the guardian classifier whether to answer; draft a reply with your persona template; check the draft against your output-policy rules for the `discord` surface and with the guardian again; then send it (or put it in the outbox). Any guardian answer that is not clear JSON with `allow: true` means silence.

[docs/AI-SAFETY.md](../../docs/AI-SAFETY.md#discord-presence-bot) has the full pipeline.

- **Persona**: the prompt template picked under Behaviour (default `discord-presence`, a neutral one). Edit it, or pick another, on the Templates page. It gets `botName`, `posture`, `warm`, `guarded` and `unprompted`.
- **People and posture**: the People tab lists everyone who wrote in an allowlisted channel, by user id. Only you set tiers (`unknown`, `known`, `trusted`, `blocked`); nothing a person writes changes theirs. Known and trusted people get a warm tone; anyone the guardian blocked is treated as guarded (at most one reply per ten minutes) until three good exchanges in a row. Blocked people are ignored entirely.
- **Spam**: four repeats of the same message shape from one person within ten minutes block that shape's fingerprint. Remove fingerprints on the People tab.
- **Unprompted messages** (off by default): a channel that had people in it in the last day, has been quiet for the quiet period, and has not heard from the bot within the cooldown gets a small chance of a short message each minute. The chance shrinks by the decay factor for every bot message there in the last day.
- **Rate limits**: per channel (5 messages, refilling one every 2 minutes) and global (20, refilling two a minute) by default; kept across restarts.
- **Notifications**: you get one when the bot's worker crashes and when the guardian blocks five or more messages within an hour.

## Running

The bot is the plugin's **worker** ([docs/PLUGINS.md](../../docs/PLUGINS.md#workers-worker-capability)): the server starts it when the plugin is enabled and the *Plugin workers* feature (Settings › Features) is on, stops it when either goes off or the server shuts down, and restarts it after a crash (1 s, 2 s, … up to 60 s; it gives up after five crashes in a row). Its state shows on the plugin page, in `GET /api/plugins` and in `npm run doctor`.

The gateway client is built into the plugin (`server/gateway.js`) on Node's built-in `WebSocket` and `fetch` (Node 22 or newer), because plugins have no `node_modules` of their own: installs never run `npm install`, and the root `package-lock.json` is for the server. It asks for server messages only (no direct messages), heartbeats, resumes after a dropped connection and backs off up to 60 s between attempts; a refused token or missing intent stops it until you fix the setting. Replies never ping anyone (`allowed_mentions` is empty).

## Live-code announcements

With the [Live Code plugin](../void-plugin-livecode/README.md#chat-and-other-plugins) enabled, the bot can post one line when you open a session: “🔴 Live coding now: <title>”. Switch on **Announce live-code sessions** under Channels and pick one of your allowlisted channels. It is off by default.

The plugin subscribes to `livecode.session-opened` on the plugin bus ([PLUGINS.md](../../docs/PLUGINS.md#plugin-bus-bus-capability)). The line goes through the `discord` output policy and the same sender as replies, so in dry run it lands in the outbox. Nothing is posted while the bot is off or its worker is stopped, or when the channel is not allowlisted; each outcome is archived as `announce.sent`, `announce.withheld`, `announce.error` or `announce.skip.*`.

## Data

All in `data/void-plugin-discord/` (0600): `settings.json` (your settings, announcements included, never the token), `state.json` (rate buckets, channel activity, per-person counters), `trust.json` (tiers, guardian history, blocked fingerprints) and `archive.jsonl` (+ `archive.1.jsonl` after 5 MiB): one line per decision with codes, ids, lengths and hashes. Message text goes in the archive only if you turn on **Store message text** (Behaviour); the page warns while it is on. See [docs/DATA.md](../../docs/DATA.md#discord-presence-bot-datavoid-plugin-discord).

## Layout

| Path | What |
|------|------|
| `server/index.js` | Entry: builds the runtime, registers the worker, mounts the routes |
| `server/runtime.js` | Wires settings, stores, sender, gateway and the presence core; start, stop, reload |
| `server/presence.js` | The decision core, `createPresence({ clock, random, ai, send, store, archive, trust, policy, log, … })`, with no network or file access of its own |
| `server/guardian.js` | The guardian classifier call and its strict verdict parser |
| `server/gateway.js` | Minimal Discord gateway and REST client |
| `server/settings.js`, `rate-store.js`, `archive.js` | Settings validation, persisted token buckets, the event archive |
| `server/routes.js` | Owner API |
| `client/` | The plugin page |
| `tests/` | `node:test` suites (run by `npm run test:unit`); no network |
