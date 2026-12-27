# Data Directory

All user-specific data must be stored in the `./data/` directory. This is the single source of truth for user configuration and persistent data, introduced in v0.8.0.

## Benefits

- **Simple Docker mounting**: Single volume mount (`-v ./data:/app/data`)
- **Easy backups**: Copy one directory to backup everything
- **Clean separation**: Code and user data don't mix

The server resolves the directory through `server/utils/data-dir.js` (`DATA_DIR`, `dataPath(...)`). Set `VOID_DATA_DIR` to use another location (the boot smoke test points it at a temp directory); it defaults to `<repo>/data`.

## Directory Structure

```
data/
├── chats/              # Chat history and conversations (<id>/chat.json, <id>/turns/; see Chats below)
├── browsers/           # Browser profiles: browsers.json and one <id>/ profile directory each (0700)
├── prompts/            # Prompt templates and variables (templates.json, variables.json)
│   ├── history/        # Saved versions: <templates|variables>/<id>/<timestamp>.json
│   └── stages/         # Your staged prompts: <name>/stage-config.json + <stage>.md (see PROMPTS.md)
├── memories/           # Memory system JSON files; inbox.json holds memories waiting for review, retrieval.json the recall settings, graph-review.json the local model's graph proposals, reasoning.json its settings (see below)
├── wallets/            # Wallet plugin data
├── audio/              # moods/: mood files (<slug>.md, see Moods below); library/: tracks (<id>.json, <id>.js, optional rendered <id>.wav from the audio renderer; audio-only tracks from plugins have <id>.json and <id>.wav, no .js); samples/: sample files Strudel tracks name as 'samples/<file>'; analysis/: soundtrack analysis cache; supercollider.json: SuperCollider render settings
├── vendor/             # Opt-in programs the owner installs, never part of Void Server: strudel/<version>/ (see Audio engines below)
├── media/
│   └── renders/        # Rendered media: <id>.<mp4|webm|gif|png> + <id>.json metadata; .tmp/ while a job runs (see Renders below)
├── health/             # dismissed.json: dismissed System Health warnings (id + message hash)
├── backups/            # Default backup location (see Snapshots below)
│   ├── neo4j/          # Neo4j exports (backup_<timestamp>.json[.gz])
│   └── snapshots/      # Full snapshots of data/ (0700 / 0600)
├── migrations/         # Migration ledger (applied.json) and lock (.lock)
├── update/             # Self-update: status.json, update.log (+ update.prev.log) and update.lock while a run is active
├── audit/              # Append-only operator audit log, one YYYY-MM.jsonl per month (0600)
├── mcp/                # MCP server: config.json ({ enabled, allowWrite }, both off by default) and .key (HTTP bearer key, 0600); see MCP.md
├── config/             # features.json: owner overrides for optional features (Settings › Features); dashboard-layout.json: the dashboard layout; plugins.json: per-plugin settings; plugin-context.json: plugin chat context switches; plugin-federation.json: which plugins may message federation peers (see below)
├── logs/               # client-errors.jsonl (+ client-errors.1.jsonl): browser error reports (0700 / 0600)
├── incidents/          # incidents.json: recurring failures grouped by fingerprint (0600)
├── notifications/      # notifications.json: the notification center behind the header bell (0600)
├── ai/                 # usage.jsonl: append-only AI usage ledger, one line per call (no prompt or reply text); quality.jsonl and quality/: response quality signals and bench runs (see below)
├── imagegen/           # Image generation: config.json (Settings › Images) and images/ (<id>.<ext> + <id>.json sidecar); see below
├── policy/             # Output policy (Settings › Policy): rules.json and violations.jsonl (+ violations.1.jsonl), 0700 / 0600; see AI-SAFETY.md
├── agent-safety/       # trust.json: default trust-store file of the agent-safety helpers (features pass their own file; 0600)
├── plugin-workers/     # status.json: last known state of each plugin worker, read by npm run doctor
├── queues/             # <plugin-name>/<name>.json: time-slotted plugin queues (0600; see Queues below)
├── void-plugin-discord/ # Discord presence bot: settings, rate buckets, trust tiers, event archive (see below)
├── void-plugin-animation/ # Animation workspace: creations/<id>.json per creation, plus its versions' code (see below)
├── void-plugin-cards/  # Cards plugin: renders/<id>.png and <id>.json per rendered card (see below)
├── void-plugin-chat/   # Peer chat: settings.json and conversations/<serverId>.json, one per peer (see below)
├── void-plugin-livecode/ # Live code plugin: state.json (session, pending suggestions, blocks) and keys.json (see below)
├── void-plugin-devtools/ # Devtools plugin: sessions/<id>.json per agent console session (see below)
├── void-plugin-finetune/ # Fine-tune plugin: exported datasets, training jobs, runner settings (see below)
├── void-plugin-vocals/ # Vocals plugin: takes/<id>.json and <id>.wav, the Piper model setting (see below)
├── void-plugin-blender/ # Blender plugin: renders/<id>.json and <id>.png|.mp4, the Blender path setting (see below)
├── void-plugin-knowledge/ # Knowledge plugin: sources.json, the ledger of reference sources and their revisions (see below)
├── void-plugin-calendar/ # Calendar plugin: events.json, the owner's events and time zone; subscriptions/ (see below)
├── ai-providers.json   # AI provider configuration, including API keys, and the vector size per embedding model (embeddingModels) (0600)
├── chat-settings.json  # Chat settings: conversation folding on/off and history budget, turn logs kept per chat
├── chat-index.json     # Cache of the chat list (title, dates, counts per chat); rebuilt from data/chats/ (see below)
├── speech/            # Dictation (whisper.cpp): settings.json and models/ggml-<id>.bin (see Dictation below); never any audio
├── secrets.json        # Encrypted named secrets, metadata + AES-256-GCM ciphertext (0600)
├── neo4j.json          # Neo4j connection settings, including the password (0600)
├── backup.json         # Backup configuration
├── backup-history.json # Backup history log
└── scheduler/          # Scheduled jobs (Settings → Jobs)
    ├── state.json      # Per job: owner toggles and schedule edits, last run, result, error, next run
    └── locks/          # <job id>.lock while a run is in progress (pid + start time)
```

`ai-providers.json` keeps, besides presets, assignments and runtimes, `embeddingModels`: `{ "<model>": { "dimensions": 256 } }`, the shorter vector size chosen for an embedding model (Settings › AI › Setup; see [MEMORIES.md](MEMORIES.md#embedding-models)). A model without an entry, or with a size it was not trained for (a hand edit), is used at its native size. Files without the key need no migration.

Memories in Neo4j record the embedding model on each node (`embeddingModel`). Memories embedded before that have none, and nothing is rewritten (a numbered migration could not reach Neo4j anyway: those run first). Instead the first time Neo4j connects with this version, the configured embedding model is stored once on an `(:EmbeddingVersioning {key: 'legacy'})` node, and every embedding without a recorded model counts as that model's from then on. Deleting the node makes the next start take the model configured then. A Neo4j export restores each memory's `embeddingModel` with its embedding; an embedding from an export without one clears the model on the node.

`data/logs/client-errors.jsonl` holds browser error reports (Logs → Browser), one JSON line each: `time`, `fingerprint`, `errorClass`, `message`, `stack`, `source`, `line`, `col`, `url` (page path only), `userAgent`, `clientTime` and `repeats` (occurrences of the same fingerprint folded into this line by the one-minute dedupe). Every field is scrubbed and stripped of URL query strings before it is written. When the file would pass 1 MiB it is renamed to `client-errors.1.jsonl` (replacing the previous one) and a new file starts. Deleting either file only clears the Browser tab.

`incidents/incidents.json` is `{ "version": 1, "incidents": [...] }`, written atomically. Each incident has `id`, `source` (a scheduler job id, `plugin:<name>` or `client:<page pattern>`), `fingerprint`, `errorClass`, `message`, `stack` (a scrubbed sample), `status` (`open`, `dismissed` or `resolved`), `count`, `firstSeen`, `lastSeen`, `dismissedAt` and `resolvedAt`. Resolved and dismissed incidents are pruned 7 days after they close and the file keeps at most 200 incidents (closed ones go first). An unreadable file is logged and replaced on the next write; it holds nothing that is not derived from failures, so deleting it is safe.

`notifications/notifications.json` is `{ "version": 1, "items": [...] }`, written atomically (0600) with every change serialised through one lock. See [Notifications](#notifications) below.

`config/features.json` holds the owner's choices from **Settings › Features**, written atomically:

```json
{ "version": 1, "overrides": { "wallet": false, "audio": true } }
```

Only features listed here are pinned; any other feature follows auto-detection or its default (every optional feature is on by default, except image generation, which is detected as on once a generator is enabled in `imagegen/config.json`). `PUT /api/features/:id` with `{ "enabled": null }` removes an entry. Turning a feature off never touches its data (`data/wallets/`, `data/federation/`, `data/ipfs/`, `data/audio/`, `data/browsers/`, `data/media/renders/`, `data/walkthroughs/`): it only hides the pages, suspends the jobs and blocks the API routes, and turning it back on brings everything back. A file that is not valid JSON is logged and left alone: every feature uses its default and changes answer 500 until you fix or delete it. Deleting the file resets every feature to its default.

`scheduler/state.json` keeps entries for jobs that are not registered right now (a disabled plugin, say), so their history and the owner's settings come back with them. A lock file left behind by a process that died mid-run is reported as an interrupted run at the next boot and removed.

## Plugin config

`config/plugins.json` holds the owner's per-plugin settings from the Plugins page, keyed by plugin name and written atomically:

```json
{
  "void-plugin-mud": {
    "enabled": true,
    "mountPath": "/mud",
    "navConfig": { "navSection": null, "navTitle": "MUD", "navIcon": "box" }
  }
}
```

- A plugin with no entry is enabled and uses the mount path and nav settings from its manifest. `enabled: false` keeps its files but skips it at the next start. Plugins you install also record `installedAt` and `installedFrom` (the source URL); one installed from a signed listing also records `listing`: `{ cid, author, sha256, repository }` (the listing, its signer, the archive's SHA-256 and the repository). A plugin with `listing` updates only from a newer listing of that repository (Plugins › Discover), never from the latest GitHub release; an update from a listing replaces the entry and records `updatedAt`.
- A `mountPath` that is not one segment (`/` then letters, digits, `-` or `_`, at most 64 characters) or that void-server uses itself is ignored when the file is read, with a warning in the log, and the plugin mounts at its default path. The next save from the Plugins page drops it.
- It lives under `config/`, not `plugins/`: `plugins/` holds the directories of plugins you install.
- Installs before this location kept it in `config/plugins.json` in the install directory. Core migration `008` copies it here at startup (an existing `data/config/plugins.json` wins) and renames the old file to `config/plugins.migrated.json`. Until the migration has run, the server, `npm run migrations` and `npm run doctor` read the old file. In Docker, a `config/` directory you mounted into the container is picked up the same way on the first start of the new image; from then on the file is in the data volume and in snapshots.

## Plugin chat context

`config/plugin-context.json` holds the owner's choices from **Plugins › Connections** for plugins that add context to chat prompts (the `chatContext` capability), written atomically:

```json
{ "enabled": true, "budgetTokens": 400, "timeoutMs": 1500, "plugins": { "void-plugin-livecode": true, "void-plugin-example": false } }
```

- `enabled` switches all plugin context off; `budgetTokens` (50-4000) is what all plugin context together may use in a prompt, headings and wrappers included; `timeoutMs` (100-10000) is how long chat waits for the providers.
- `plugins` holds the owner's switch per plugin. A plugin without an entry adds context only when it ships with void-server (`plugins/`); a user-installed plugin waits until you turn it on.
- A missing file or an out-of-range value reads as the default. Nothing else is stored: a provider's last run is kept in memory for the Connections tab, and what a chat reply received is recorded on the message (`pluginContext`, see [Chats](#chats)).

`config/plugin-federation.json` holds the owner's choices from **Plugins › Connections** for plugins with the `federation` capability, `{ "plugins": { "<plugin-name>": true|false } }`, written atomically. Without a choice, in-tree plugins may message peers and user-installed plugins may not.

The plugin bus keeps no files: link counters on the Connections tab are in memory and start at zero after a restart.

## Dashboard layout

`config/dashboard-layout.json` holds the owner's dashboard arrangement from **Edit layout**, written atomically, so it is the same on every device:

```json
{
  "version": 1,
  "widgets": [
    { "key": "core:services", "size": "lg", "hidden": false },
    { "key": "void-plugin-mud:summary", "size": "sm", "hidden": false },
    { "key": "core:tips", "size": "sm", "hidden": true }
  ],
  "updatedAt": "2026-12-11T10:00:00.000Z"
}
```

- `key` is `core:<id>` for a core card (`hero`, `ready`, `tips`, `services`, `health`, `exposure`) or `<plugin name>:<id>` for a plugin widget ([PLUGINS.md](PLUGINS.md#dashboard-widgets)); `size` is `sm`, `md` or `lg`. Order is the dashboard order.
- Widgets not listed (new core cards, a newly installed plugin) appear after the listed ones at their default size. Entries for widgets that are not loaded (a disabled plugin) are skipped on the dashboard and kept in the file, so the widget returns where it was.
- API (owner only): `GET /api/dashboard/layout` answers `{ layout }` (`null` without a saved layout), `PUT /api/dashboard/layout` with `{ widgets }` replaces it (at most 100 entries, unknown fields, bad keys or sizes and duplicate keys answer 400; the body is capped at 16 KB), and `DELETE /api/dashboard/layout` (**Reset to default**) removes the file.
- A file that does not parse or validate reads as the default layout and is replaced by the next save. Deleting it resets the dashboard.

## Queues

`queues/<plugin-name>/<name>.json` is one time-slotted queue of a plugin with the `queue` capability ([PLUGINS.md](PLUGINS.md#time-slotted-queues-queue-capability)), written atomically (0600) with each change serialised per file:

```json
{
  "version": 1,
  "slotMs": 900000,
  "retry": { "baseMs": 60000, "factor": 2, "capMs": 3600000, "maxAttempts": 5 },
  "items": [
    {
      "id": "scene-12",
      "payload": { "scene": 12 },
      "scheduledFor": null,
      "slotAt": "2026-12-11T10:15:00.000Z",
      "status": "queued",
      "attempts": 1,
      "nextAttemptAt": "2026-12-11T10:17:00.000Z",
      "lastError": "renderer unavailable",
      "finishedAt": null
    }
  ]
}
```

- `scheduledFor` is the time the plugin asked for, or `null`; `slotAt` is when the item runs (its `scheduledFor`, or the slot it was given). Items are kept in `slotAt` order.
- `status` is `queued`, `running`, `done` or `failed`. `nextAttemptAt` is set while a failed attempt waits for its retry; `lastError` is scrubbed of secrets.
- At most 1000 items; only the 50 most recent `done` items are kept. Payloads are at most 16 KiB of JSON.
- The owner reorders, retries and removes items under **Settings → Jobs → Queues**. Disabling or uninstalling the plugin leaves its queues in place; deleting a file deletes that queue. A file that cannot be read is logged and left out of the list.

## Notifications

The bell in the header lists short messages for the owner. The core adds them for a failed Neo4j backup or snapshot (`high`), a newly discovered federation peer that is not yet trusted (`normal`, folded into one item), a plugin update (`low`, once per version per server run), a finished (`low`) or failed (`high`) client rebuild, and each newly opened incident (`high`). Plugins with the `notify` capability add their own ([PLUGINS.md](PLUGINS.md#notifications-notify-capability)).

```json
{
  "id": "ntf_0123456789ab",
  "createdAt": "2026-12-10T09:00:00.000Z",
  "updatedAt": "2026-12-10T09:05:00.000Z",
  "priority": "high",
  "title": "Scheduled backup failed",
  "body": "No space left on device",
  "source": "core:backup",
  "dedupKey": "snapshot-failed",
  "link": "/settings/jobs",
  "read": false,
  "dismissed": false,
  "count": 2
}
```

- `priority` is `low`, `normal`, `high` or `critical`. `source` is `core:<area>` or `plugin:<plugin-name>`. `link` is an in-app path or `null`.
- `title` (one line, 200 characters), `body` (plain text, 2000 characters), `dedupKey` and `link` are scrubbed of secrets before they are written.
- **Dedupe:** a new notification whose `dedupKey` matches an unread, undismissed item raises that item's `count`, sets `updatedAt` and takes the newer title, body and link (its priority never goes down). Once the item is read or dismissed, the next one starts a new item.
- **Cap:** at most 500 items. Read items (dismissed ones count as read) are dropped first, oldest activity first; only then the oldest unread items.
- **Dismiss** hides an item and marks it read; **Clear read** (`DELETE /api/notifications`) removes every read item, dismissed ones included.
- API (owner only): `GET /api/notifications` (`unread=true|false`, `priority`, `limit` 1-200, default 50, `offset`; answers `items`, `total` and unread `counts` by priority), `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/dismiss`, `DELETE /api/notifications`. Every change emits `notifications:changed` with the unread counts to the owner's sockets.
- An unreadable file is logged and replaced on the next write. Deleting the file only empties the bell.

## Prompt history and shipped defaults

Every save of a prompt template or variable (create, edit, reset to default, restore, default upgrade) writes a snapshot to `data/prompts/history/<kind>/<id>/<timestamp>.json`, where `<kind>` is `templates` or `variables` and `<timestamp>` is the save time with `:` and `.` replaced by `-` (for example `2026-12-10T09-00-00-123Z`). The first save of an item with no history also keeps the version it replaced. The newest 50 versions per item are kept. An id that is not a plain file name gets a hashed directory name.

```json
{ "version": "2026-12-10T09-00-00-123Z", "kind": "variables", "id": "systemPrompt", "savedAt": "2026-12-10T09:00:00.123Z", "reason": "update", "hash": "<sha256 of the item>", "item": { "...": "..." } }
```

The Templates and Variables pages open the history from each item: compare a version with the current one and restore it. Restoring saves a new version; nothing is removed from the history. API: `GET /api/prompts/<kind>/<id>/history`, `GET .../history/<version>`, `GET .../history/diff?from=<version|current>&to=<version|current>`, `POST .../history/<version>/revert`.

**Upgrading shipped defaults.** `data_template/prompts/defaults-manifest.json` holds the content hash (sha256 of the item without `createdAt`/`updatedAt`, keys sorted) of every shipped template and variable and of their earlier shipped versions. At startup, a stored template or variable whose hash matches an earlier shipped version was never customised: it is replaced with the current default, the change is saved as a history version (`reason: "default-upgrade"`, with the old copy kept as its baseline) and logged. Anything else is left alone, and a second start changes nothing. After editing `data_template/prompts/`, run `node scripts/prompt-defaults-manifest.js` and commit the manifest with the change; a unit test fails while it is stale.

The manifest covers `templates.json` and `variables.json` only. Shipped staged prompts (`data_template/prompts/stages/`) are never copied into `data/`: they are read from `data_template` directly, so a new version takes effect without an upgrade step.

## Staged prompts

A staged prompt runs as a series of AI calls, one per stage, each stage able to use the outputs of earlier ones. Each is a directory holding `stage-config.json` and one `<stage>.md` template per stage. Shipped ones are in `data_template/prompts/stages/<name>/`; your own go in `data/prompts/stages/<name>/`. A directory in `data/` replaces the shipped one of the same name as a whole (files are not merged), so to change a shipped staged prompt, copy its directory into `data/prompts/stages/` and edit the copy; delete the copy to go back to the shipped one. Configs are validated strictly whenever they are read; a staged prompt with any error is listed but not run. Nothing is written to these directories by the server. The config format, the template syntax and the API are in [PROMPTS.md](PROMPTS.md).

## Chats

Each chat is a folder, `data/chats/<id>/`:

- `chat.json` is the chat: its metadata, every message (a tree, so a chat can branch) and the fold state of each branch. It is the only copy of the conversation. Every change is written to a temporary file and renamed over it, and changes to one chat are applied one at a time, so a reply arriving while the chat is renamed (or two tabs sending at once) loses nothing.
- An assistant message that had memories in its prompt carries `citations`: one entry per memory, with its label, id, whether and where the reply cites it, and a preview of its text ([MEMORIES.md](MEMORIES.md#citations)).
- An assistant message whose prompt had plugin context (the `chatContext` capability) carries `pluginContext`: one entry per provider that ran, `{ plugin, provider, status, tokens, requestedTokens, maxTokens, truncated, durationMs, signals, error, text, ref, label, cited, spans }` ([CHAT.md](CHAT.md#plugin-context)). `text` is the exact text a sent block carried (null for one left out), at most the plugin context budget in all. With citations on, a sent block has `ref` (`P1`, ...), `label` (`P1-k3f9`), `cited` and `spans`, as memory citations do. Replies written before plugin citations have no `text`, `ref` or `label`. A reply to a message sent with `usePluginContext: false` carries `pluginContextOff: true`, so **Try again** leaves plugin context out too.
- An assistant message whose model wrote reasoning (`<think>` blocks) keeps it as `thinking`, apart from `content` (at most 20,000 characters); it is never sent back to the model. A reply written by **Try again** carries `retryOf`, the id of the reply it was tried against, and sits on its own branch forked at the question ([CHAT.md](CHAT.md#trying-again)).
- `turns/<NNNN>/` holds the debug log of one turn: `request.json` (the compiled prompt sent to the AI, with the recalled memories and plugin context in it, and `pluginContext`, the same entries as on the message), `response.json` (what came back) and `memory.json` (memories recalled and created, how each scored, the memory budget and what it left out, and the citations). Only the most recently written turns of a chat are kept: 50 by default, set with `turnLogs.keep` in `chat-settings.json` (0 to 1000; `0` writes no turn logs). The cap is applied when a turn starts, so an older chat is trimmed the next time it is used. The owner can read them: `GET /api/chat/<id>/turns` lists a chat's logged turns, most recent first, and `GET /api/chat/<id>/turns/<n>` returns one. Change the cap with `PUT /api/chat/settings` and `{ "turnLogs": { "keep": 20 } }`.

`data/chat-index.json` is a cache of what the chat list shows (title, template, dates, message and branch counts), so listing chats does not read every conversation. Each entry records the size, modification time and inode of the `chat.json` it was built from; on every listing the entries are checked against the files, and a missing or outdated entry is rebuilt from its `chat.json`. Deleting the index, restoring chats from a backup or editing a `chat.json` by hand is therefore safe: the next listing puts it right. Nothing is stored only in the index.

Chats saved by earlier versions need no migration step: a single-file chat (`data/chats/<id>.json`) is moved into its folder the first time it is listed or opened, and a chat with a flat message list is converted to the tree format the first time it is opened.

## Dictation

Local speech to text for the mic in Chat ([CHAT.md](CHAT.md#voice), [ADR 0032](decisions/0032-local-dictation-with-whisper-cpp.md)) keeps two things in `data/speech/`, and never a recording:

- `settings.json`: `{ mode, whisper, model, language, nativeSince }`. `mode` is `docker` (the default: whisper.cpp in the `void-whisper:local` sandbox image) or `native` (the owner's own `whisper-cli`; `nativeSince` is when that was chosen). `whisper` is that program's absolute path, or `null` to find it on `PATH`. `model` is one of `tiny.en`, `base.en` (the default), `base` and `small`; `language` is `auto` or a code such as `de` (English-only models always use `en`). Written by `PUT /api/speech/settings`; delete the file to go back to the defaults.
- `models/ggml-<id>.bin`: the model files the owner downloaded in Settings › AI › Software, each from one pinned revision of the whisper.cpp model repository and kept only when its SHA-256 matches (a download in progress is `<file>.partial`). Delete one to free the space; a file of the wrong size counts as not downloaded.

Each recording is written to a temporary directory for whisper.cpp to read and removed when the text comes back (or the transcription fails).

## Chat folding

Long chats are folded so their history fits a token budget (estimated as characters / 4). When the history of the active branch passes the budget in `chat-settings.json` (`{ "folding": { "enabled": true, "budgetTokens": 8000 } }`, editable from the chat view), the oldest messages not yet folded are summarised by the chat's AI preset into a recollection, and prompts carry the recollection plus the recent messages.

The fold state is stored per branch in the chat's `chat.json`:

```json
"folds": {
  "branch-main": {
    "boundaryMessageId": "msg-...",
    "recollection": "Summary of every message up to and including the boundary",
    "foldedCount": 24,
    "updatedAt": "2026-12-10T09:00:00.000Z",
    "memoryId": "mem_042"
  }
}
```

- The boundary only moves forward, several messages at a time, and the recollection for a boundary is reused word for word, so the start of the prompt stays the same between turns.
- A branch without its own state uses the state of a branch whose boundary is on its path, and keeps a copy. Deleting a branch removes its state; clearing a chat removes all of it.
- When the memory system is available, each new recollection is also stored as a memory with `source: "chat-fold"` and the tags `chat-fold` and `chat:<chat id>` (`memoryId` above).
- If summarising fails, that turn sends the newest history that fits the budget and the fold is tried again on the next turn.
- With folding off, prompts carry the last 20 messages (or `maxHistory`) as before.

- A chat may have a memory `space` (in `chat.json`, set from the chat header): the chat then recalls shared memories plus memories in `space:<id>`, and memories written in it (model proposals, recollections) default to that scope. See [MEMORIES.md](MEMORIES.md#scopes).

### Memory recall settings (`data/memories/retrieval.json`)

How recall follows the graph, decays with age, fills the chat's memory budget and asks for citations ([MEMORIES.md](MEMORIES.md#recall-settings)). Written atomically by `PUT /api/memories/retrieval`; absent until the first change. A missing group or field, or a value out of range, reads as its default, so the file can be edited by hand or deleted to go back to the defaults.

```json
{
  "graph": { "enabled": true, "hops": 1, "seeds": 5, "weight": 0.5 },
  "recency": { "enabled": true, "halfLifeDays": 180, "weight": 0.3 },
  "context": { "budgetTokens": 1200, "maxMemories": 12, "minRelativeScore": 0.4 },
  "citations": { "enabled": true }
}
```

### Memory inbox (`data/memories/inbox.json`)

Memories waiting for review (see [MEMORIES.md](MEMORIES.md#memory-inbox)), written atomically:

```json
{
  "version": 1,
  "settings": { "autoApproveModel": false },
  "items": [
    {
      "id": "inbox_0f3a9c1b2d4e5f60",
      "kind": "model",
      "reason": "Proposed by the model in a chat reply",
      "source": { "chatId": "chat-...", "templateId": "clawedegregore" },
      "proposed": { "text": "...", "context": "", "category": "social", "importance": 0.7, "tags": [], "scope": "space:work" },
      "hash": "<sha256 of the normalised text>",
      "createdAt": "2026-12-10T09:00:00.000Z"
    }
  ],
  "tombstones": [{ "hash": "<sha256>", "at": "2026-12-10T09:05:00.000Z", "outcome": "dismissed" }]
}
```

- `kind` is `model`, `federation` (`source` has `sourceServerId`, `originalId`, `contentHash`), `marketplace` (an IPFS import; `source` has `cid`) or `record` (a published record imported by CID; `source` has `cid`, `root` and `author`, and `own: true` when the record is the owner's own, published here or signed by this server's wallet on another machine: approving it creates an ordinary memory with the source `manual` instead of `record`). A `record` item that corrects an imported memory also has `source.memoryId` and `previous`, what the memory had when the item was held (`text`, `context`, `category`, `tags`, `importance`), and its `hash` is taken from the version's CID, not the text.
- `signals` (only when present) lists prompt-injection signal codes found in the proposed text or context, such as `["ignore-instructions"]` (see [AI-SAFETY.md](AI-SAFETY.md#detectinjectiontext)).
- At most 200 items; while full, new proposals are refused and logged.
- `tombstones` keep only a hash (of the text, or of the record CID for a correction) and when it was approved or dismissed (at most 500, for 30 days), so the same text is not held again in that time.
- Nothing in the inbox is embedded or in Neo4j. Deleting the file drops every pending item and resets the setting to off.

### Memory graph review (`data/memories/graph-review.json`)

What the local model, or a federation peer's supersession, proposes about the memory graph, waiting for the owner ([MEMORIES.md](MEMORIES.md#graph-review)), written atomically:

```json
{
  "version": 1,
  "items": [
    {
      "id": "review_0123456789abcdef",
      "kind": "contradiction",
      "origin": "scan",
      "model": "Ollama (light)",
      "reason": "One says tea, the newer one coffee",
      "a": "mem_1", "b": "mem_2", "suggestion": "supersedes", "newer": "mem_2", "older": "mem_1",
      "hash": "pair:mem_1|mem_2",
      "createdAt": "2026-12-10T09:00:00.000Z"
    }
  ],
  "tombstones": [{ "hash": "entity:ada lovelace", "at": "2026-12-10T09:05:00.000Z", "outcome": "dismissed" }],
  "judged": [{ "hash": "pair:mem_3|mem_7", "at": "2026-12-10T09:06:00.000Z" }],
  "waiting": [{ "newer": "fed_peer_9", "older": "fed_peer_4", "peer": "void-peer", "key": "<the peer's base58 public key>", "at": "2026-12-10T09:07:00.000Z" }]
}
```

- `kind` is `contradiction` (`a`, `b`, `suggestion` `supersedes` or `contradicts`, `newer`, `older`), `relation` (`from`, `to`, `relation` `supports` or `elaborates`) `entity` (`entity: { name, kind }`, `memoryIds`) or `peer-revoked` (`newer`, `older`: a supersession the owner accepted from a peer that the peer no longer states; approving revokes it here, with the hash `revoked:pair:...`). `origin` is `chat`, `analyze`, `scan` or `peer` (a federation peer's supersession or `peer-revoked`, with `peer`, its server id).
- No memory text is stored here: the review reads the memories from the graph when it lists them. `reason` is the model's one-line reason (at most 300 characters).
- At most 200 items; while full, new proposals are refused. `tombstones` keep the decided pair of memory ids or the normalised entity name (at most 5000, no expiry), so a decision is not asked again. `judged` keeps the pairs a contradiction scan sent to the model, whatever it answered (at most 10,000, apart from the decisions so they never push one out), so the next scan does not send them again; a judged pair can still be proposed by a later analysis.
- `waiting` holds the supersessions a federation peer sent, as this server's memory ids, with `key`, the public key that signed the export, until both memories are in the graph; then each becomes a `peer` item or is dropped ([FEDERATION.md](FEDERATION.md#supersession-between-servers)). A later export of that peer that no longer states a pair drops it. At most 1,000, the oldest dropped first. A file without it reads as empty.
- Deleting the file drops the pending proposals and forgets the decisions; nothing in the graph changes.

### Memory reasoning settings (`data/memories/reasoning.json`)

`{ "analyzeChat": true, "preset": null, "tier": "light" }`: whether memories saved from chat are analysed, the local preset to use (`null` picks one: the chat preset when it is local, else the first enabled local preset) and its model tier. Written by `PUT /api/memories/reasoning/settings`; absent until the first change; a missing or bad value reads as its default.

### Federation peers (`data/federation/peers.json`)

The authoritative list of federation peers (see [FEDERATION.md](FEDERATION.md#where-peers-are-stored)): a JSON array of peer records with `serverId`, `publicKey`, `endpoint`, `trustLevel` (`unknown`, `seen`, `verified`, `trusted` or `blocked`), `verifiedAt`, `healthScore`, `isProtected` and what the peer advertises about itself (`customName` and `version` are kept only as text, at most 64 characters). A record whose `serverId` does not fit its `publicKey` is left out when the file loads, and is gone after the next save, with a notification. That is an ID of the derived form (`void-` and 8 hex digits) that its key does not give, or an ID that is not `void-` and 1 to 64 of `a-z`, `0-9` and `-`. A protected bootstrap node is kept, with a notification ([FEDERATION.md](FEDERATION.md#key-changes)).

A record may also carry `reverify`: `{ "reason": "legacy-verification", "at": "<when it was reset>", "verifiedAt": "<the old verification time, if any>" }`. Core migration `011` adds it when it puts a peer that a release up to 0.17.5 marked `verified` (without checking a signature) back to `seen`; the server adds it likewise to such a level it finds only in the Neo4j copy. The Federation page shows **Re-verify** on those peers, and verifying the peer or setting it to `verified` or `trusted` removes the field. The migration changes `trustLevel`, `verifiedAt` and `reverify` of `verified` peers only, rewrites the file only when there is such a peer, and touches no other file.

### Published memory cursor (`data/federation/published-memories.json`)

`{ "hub", "signer", "cursor", "received" }`: how far the relay hub's published memories have been read ([FEDERATION.md](FEDERATION.md#receiving-published-memories)), and the content hashes already taken in (at most 10,000). It holds no memory text. Another hub or signer, or deleting the file, reads from the start.

### Published records (`data/federation/records/`)

The record store for memories published as immutable signed records ([MEMORIES.md](MEMORIES.md#publishing-a-record)). It is append-only and holds files, not Neo4j, so snapshots copy it and a Neo4j restore leaves it alone.

| File | Contents |
|------|----------|
| `objects/<cid>.json` | The canonical bytes of one record, named by its CID (`bafkrei...`). Written once (atomically, 0600) and never rewritten. When the file is missing but its log line is there, importing the record again writes it back from bytes that verify to the CID, and the file of an own record is fetched again from the local IPFS node when its history is read; a file with other bytes is left alone |
| `log.jsonl` | One JSON line per event, appended only (0600): `{ at, event, cid, kind, author, root, target, origin }`. `event` is `created` and `origin` is `own` for a record this server published; `received` for a record imported by CID, with `origin` `cid-import` (a record the mirror fetched from a peer has `peer:<server id>`; an origin is `own`, `cid-import` or `peer:` and a server id of letters, digits and `_.:-`, anything else is refused). A mirrored record that is dropped gets one more line with `event` `dropped` (same fields as its first line); its file is deleted, and a later walk does not fetch it again; its `root` lets the history of that root show it as dropped. Only `peer:` records can be dropped. A record imported by CID or mirrored whose author is a wallet on this server (published from another machine with the same wallet) is claimed as own: one more line with `event` `claimed` and `origin` `own` (its other fields as its first line), after which it counts as own everywhere (patching, withdrawing, the unpin refusal, the Records tab) and can no longer be dropped. Claims are made when the mirror stores such a record, when its root is imported, patched or withdrawn, when federation starts (before the mirror job) and when wallet addresses are added |
| `burns.jsonl` | The record burn ledger ([ADR 0027](decisions/0027-record-burns.md)), one JSON line per event, appended only (0600): `{ at, event, cid, tx, ... }`. `hint` (with `source` `chain` or `owner`; a chain scan writes one only for a transaction that checked out, followed at once by its `verified` line) and `signed` (this server's own burn: `wallet`, `amountRaw`, written before the transaction is sent) name a transaction as a burn for a record; then one final line: `verified` (`raw` amount in raw units, `decimals`, `burner`, `endorsement: true` when the burner is not the record's author ([ADR 0036](decisions/0036-record-burn-endorsements.md); absent on the author's burns and on lines written before it), `slot`, `blockTime`, `network`, `mint`), `rejected` (`reason`: the transaction does not prove a burn for that record), `failed` (the network refused the transaction; nothing was burned) or `lapsed` (not found a day after it was named). A final state is never checked again. A half-written line is skipped. Only verified lines on the configured network and mint count toward a record's weight; endorsements count apart from it, each at least the note minimum |

The in-memory index is rebuilt from the log at startup, in the order of the lines' `at` times (lines with the same time keep their file order), so a merged log that has older lines after newer ones loads the same. Apart from dropping a mirrored record, nothing deletes or rewrites a file here, a snapshot restore included: a restore adds the record files the disk lacks (a new machine gets its records back), never overwrites or deletes a record file that is on disk, with or without the delete option, and appends to `log.jsonl` and `burns.jsonl` the snapshot's lines they do not have (exact line match, in the snapshot's order, each once). A record file is first written complete to a temp file beside it, then put in place by a hard link that fails when the file exists; on a filesystem without hard links the temp file is renamed into place after checking the file is still absent, so it still never replaces one. After the restore the record store reads the log again (no restart needed for records). Every own record is then added to the IPFS node and pinned again in the background, after the restore has answered and outside its lock, since a new machine's node holds none of them: each add may take 10 seconds, the pins are noted in `ipfs/pins.json` with one write at the end, and the server log shows progress and the outcome. This is skipped when the IPFS feature is off or the node does not answer within 5 seconds. Deleting the directory by hand drops the local copies, but a published record stays on IPFS wherever it was pinned or copied.

### Record mirror (`data/federation/record-mirror.json`)

The settings and state of the job that mirrors peers' published records ([FEDERATION.md](FEDERATION.md#mirroring-published-records)), written atomically.

- `settings`: `mode` (`trusted`, `verified` or `off`; default `trusted`), `maxBytes` (storage budget for mirrored records, default 268435456, 1048576 to 17179869184), `maxPerPeer` (records per peer per run, default 500, 1 to 5000), `fetchTimeoutMs` (default 30000, 1000 to 120000) `autoPropose` (propose newly mirrored publish records from trusted peers to the memory inbox; default `false`) and `burnToPropose` (with `autoPropose`, propose only those whose verified burn meets the minimum; default `false`). A missing or out-of-range value reads as its default.
- `blockedAuthors`: base58 author keys (at most 1000) the mirror ignores and import by CID refuses.
- `peers`: by server id, the last run of each peer: `lastRun`, `result` (`ok`, `error` or `skipped`), `stored`, `error` (an HTTP status or a fixed phrase, never text the peer wrote), `resume` (by author, a list of at most 4 `{ cid, failures }`, oldest first: where an early-stopped walk continues and how many fetches of it failed in a row; a single CID saved by an earlier version still reads) and, while a run of that peer is under way, `running` (when it started). Entries for peers no longer in the peer list are pruned at the start of each run.
- `pendingApply`: `{ cid, kind, root?, since, attempts, from? }`, oldest first, of stored records that could not be applied yet: corrections and withdrawals (the graph was down, applying failed, the run was stopped or crashed before applying them, or their author was unblocked), and with `autoPropose` the publish records to propose (`from` is the peer they came from). `attempts` counts failed applies (not waits for Neo4j); a correction or proposal is given up after 10, a withdrawal (one per `root`) never. Over 1000 entries, proposals, then corrections, then withdrawals of roots not in `memoryRoots` are dropped, oldest first; a withdrawal of a root in `memoryRoots` never is. They are retried at the start of each run, also with the mode `off` or the IPFS feature off. A list of bare CIDs saved by an earlier version still reads (each entry's kind is filled in from the record store); an earlier version reading this list keeps none of its entries.
- `memoryRoots`: the CIDs of the held roots with a held correction or withdrawal that a memory on this server pointed at when Neo4j last answered, refreshed at the start of every run it answers (asked 1000 roots per query).
- `reconcileWithdrawals`: `true` after a withdrawal was dropped from `pendingApply`; the next run Neo4j answers queues again every mirrored withdrawal of a root a memory points at (a memory may have been made after `memoryRoots` was last refreshed), then sets it back to `false`, unless another withdrawal was dropped meanwhile.
- `budgetNotified`: whether the storage-budget notification was sent; it is cleared by a run that was neither stopped by the budget nor aborted.

### Canons (`data/federation/canons/`)

Canon documents: versions, approvals and proposals of the canons this server created, subscribed to or was sent ([FEDERATION.md](FEDERATION.md#canons), [ADR 0028](decisions/0028-canons-govern-published-records.md)). Append-only like the record store, except that proposals no version accepted are dropped over a cap, and what the owner no longer needs to see is pruned: versions before the checkpoint (but the genesis, and the forks the owner chose at with each branch's first version), after a branch's first version, waiting versions behind the current one or replaced by a newer one from the same key, with their approvals.

| File | Contents |
|------|----------|
| `objects/<cid>.json` | The canonical bytes of one canon document, named by its CID. Written once (atomically, 0600), never rewritten or deleted |
| `log.jsonl` | One line per document, appended only (0600): `{ at, cid, kind, canon, author, origin, seq, prev, target, stewards, threshold }` (the last five copied from the document, so the canon can be counted without reading every object), `origin` `own` (signed here), `received`, or `requested` (one the owner imported or followed by CID, kept beyond the per-key limits). A document dropped (a proposal over the cap, a waiting version replaced, or a version pruned) gets a later `{ ..., event: "dropped" }` line, and its object file goes |

A snapshot restore adds the documents the disk lacks, appends the snapshot's log lines it does not have, and never overwrites or deletes a document, with or without the delete option (the same rule as published records); the canon store then reads its log again.

### Canon subscriptions (`data/federation/canon-subscriptions.json`)

The owner's canon subscriptions, written atomically: `{ subscriptions: { [canon CID]: { canon, active, mode, subscribedAt, unsubscribedAt, checkpoint, lastHead, history, chosen, lastSync, error, entries } } }`. `mode` is `review` or `auto`; `checkpoint` the version the owner confirmed or followed last and `lastHead` the last version accepted since (the followed head only advances from it, and stays there while the canon is forked); `history` the last 50 `{ at, action, mode?, version? }` (subscribe, mode, follow, unsubscribe); `chosen` the last 50 forks the owner chose a branch at, `{ at, branch }` (the version before the fork, the branch chosen), kept in the store with each branch's first version; a canon created here, or whose genesis a steward here approved, has an entry with `active` false that pins it; `entries`, by record CID, what bringing that record in last did (`{ outcome, at, memoryId?, inboxId?, error? }`). Unsubscribing sets `active` to `false` and keeps everything else. Deleting the file unsubscribes from every canon (their memories leave chat recall), forgets the checkpoints (each canon asks for a version to be confirmed again) and the outcomes; it deletes no memory or document.

Memories of a canon's records are ordinary memory nodes with the scope `canon:<canon CID>`; one whose record the canon no longer lists has `canonRemovedAt` (when it was noticed), taken off again if the canon lists it again.

### Refused canon documents (`data/federation/canon-refused.json`)

`{ keys: [...] }`, written atomically (0600): the canon documents peers listed that this server refused, so a sync does not fetch them again. `<canon> <cid>` for a document that can never be kept for that canon (invalid, another canon's, not signed by a steward, or following one of those); `<canon>@<tip> <cid>` for one that does not fit what is kept while the followed line ends at version `<tip>` (it is tried again once the line moves). At most 10,000, the oldest forgotten first. An owner's import or follow never reads it. Deleting it only means refused documents are fetched and refused once more.

### Remote pins (`data/federation/record-remote-pins.json`)

Remote pins of held records on Pinata by their CID ([FEDERATION.md](FEDERATION.md#pinning-a-record-on-pinata-by-its-cid)), written atomically.

- `capability`: Pinata's last answer on whether the configured key may pin by CID: `key` (the first 16 hex characters of the SHA-256 of the JWT, so an answer belongs to the key it was asked with; never the JWT), `supported`, `api` (`v3` or `legacy`), `checkedAt`, and after a refusal `refusals` (the API, HTTP status and Pinata's short message for each).
- `jobs`: by CID, `{ cid, kind, source, api, remoteId, state, remoteStatus, error, requestedAt, updatedAt, checkedAt, checks, nextCheckAt, attempts, reachability: { status, message }, lastCheckError? }`. `state` is `queued`, `searching`, `pinned` or `failed`; `remoteStatus` is Pinata's own status; `source` is `own`, `mirrored` or `imported`. Settled jobs past the newest 500 are forgotten; active ones are kept.

Deleting the file forgets the jobs and the capability answer; it does not unpin anything on Pinata.

### Plugin statement pin settings (`data/federation/plugin-statement-pins.json`)

`{ autoRemote }`, written atomically: whether your own plugin statements are pinned on Pinata automatically ([ADR 0033](decisions/0033-own-plugin-statements-pinned-on-ipfs.md)). Off (`false`, or no file) by default; deleting it turns it off.

### Plugin statement remote pins (`data/federation/plugin-statement-remote-pins.json`)

Remote pins of your own plugin statements on Pinata by their CID ([PLUGINS.md](PLUGINS.md#pinning-your-statements), [ADR 0033](decisions/0033-own-plugin-statements-pinned-on-ipfs.md)), written atomically. The same shape as the [record remote pins](#remote-pins-datafederationrecord-remote-pinsjson): a `capability` answer for the configured key and `jobs` by CID, where `kind` is `listing`, `review` or `retract` and `source` is always `own`, and a JWT Pinata rejected is kept as `capability: { supported: false, rejected: true }`. Deleting it forgets the jobs (with automatic remote pins on, the next run asks Pinata again for every pinned statement); it does not unpin anything on Pinata. Which statements are pinned on the local node is in the IPFS pin registry (`data/ipfs/pins.json`, `type: plugin-statement`).

### Plugin statements (`data/federation/plugin-statements/`)

Signed plugin listings, reviews and retractions, the owner's own and those pulled from peers ([PLUGINS.md](PLUGINS.md#discovering-plugins), [ADR 0023](decisions/0023-signed-plugin-statements.md)). Your own statements are append-only, like the published records beside it. What peers sent is held within quotas: statements by the peer's bound wallets and at most 2 other authors per peer, across pulls (each pull drops the others past 2, oldest first, including wallets no longer bound), at most 500 per peer (past it, that peer's oldest goes), 200 per author and 5,000 in all (past it, the peer holding the most gives up its oldest, and a statement from that peer itself is refused). Each pull first drops what blocked and removed peers sent. Your own statements are pinned on the IPFS node (and on Pinata when it is set up); what peers sent is never pinned ([ADR 0033](decisions/0033-own-plugin-statements-pinned-on-ipfs.md)).

| File | Contents |
|------|----------|
| `objects/<cid>.json` | The canonical bytes of one statement, named by its CID (`bafkrei...`). Written once (atomically, 0600) and never rewritten. Deleted only when the last peer that sent it is dropped; your own are never deleted |
| `log.jsonl` | One JSON line per source of a statement, appended only (0600): `{ at, event, cid, origin }`. `event` is `created` with `origin` `own` for a statement signed here, `received` with `origin` `peer:<server id>`, or `dropped` when a quota or a prune drops that peer as a source (never `own`). A statement that arrives from a second peer gets a second line, not a second file |

The index is rebuilt from the log on first use; each object is checked against its CID when it is read. A snapshot restore treats this directory as it treats published records: it adds files `data/` lacks, never overwrites or deletes one, and appends the snapshot's missing log lines; the store reads the files again afterwards. Deleting the directory by hand forgets every statement here; your own may still be held by peers that pulled them.

### Plugin directory pulls (`data/federation/plugin-directory.json`)

The last pull of plugin statements from peers, written atomically: `lastPull` (when the last pull ended) and `peers`, by server id, `{ at, ok, received, rejected, skipped, refused, dropped, wallets, bindingError? }` (`refused`: over that peer's quotas; `dropped`: statements dropped because their authors were past the peer's allowance of unbound authors; `wallets`: the wallets its binding bound to it, kept from the last binding when the binding route did not answer; `bindingError`: why its binding did not count) or `{ at, ok: false, error, wallets, dropped }` (an HTTP status or a fixed phrase, never the peer's own text). Entries for peers no longer in the peer list are pruned at each pull. Deleting it only clears what the Discover tab shows of past pulls and which wallets peers last bound; the next pull reads every binding again.

### Wallet binding (`data/federation/wallet-binding.json`)

This server's wallet binding as served to peers ([FEDERATION.md](FEDERATION.md#plugin-listings-and-reviews)), written atomically: `{ binding, wanted, serverId, serverKey }`. `binding` is the signed document (null when no wallet could sign), and `wanted` is the wallets it was built for, including any that could not sign. It is signed again only when those wallets or the server key change, so a wallet that cannot sign does not make every request sign a new binding. Deleting the file only makes the next peer request sign a new one.

### Record burns (`data/federation/record-burns.json`)

The record burn settings and chain scan state ([FEDERATION.md](FEDERATION.md#record-burns)), written atomically (0600). The burn ledger itself is `burns.jsonl` in the record store (above).

- `settings`: `burning` (default `false`: nothing can be burned), `verify` (find and verify burns on chain; default `true`), `network` (`mainnet-beta`, `devnet`, `testnet` or `localnet`; default `mainnet-beta`), `mint` (default the $CLAWED mint), `decimals` (default 6) and `amounts` (the minimum per record kind in whole tokens, as decimal strings: `publish` 1000, `patch` 250, `invalidate` 250, `annotate` 100). A missing or invalid value reads as its default.
- `scans`: by author, `{ until, before, top, at }`: `until` is where a new pass stops (the newest signature of the last pass that caught up); `before` and `top` are set while a pass is under way (the oldest signature handled so far, where the next scan resumes, and the newest signature of that pass, which becomes `until` once it catches up); `at` is when the author was last scanned.

Deleting the file resets the settings (burning off) and makes the next scans read each author's recent signatures again; the ledger and its verified burns stay.

### Output policy (`data/policy/`)

`rules.json` holds the rules from **Settings › Policy** (`{ "version": 1, "rules": [...] }`, written atomically, 0600). There is no file until the first save, and no rules means nothing is checked. `violations.jsonl` (0600) gets one line per violation: rule id, action, surface, attempt, time, and a 16-hex sha256 prefix and the length of the checked text, never the text. It rotates to `violations.1.jsonl` at 1 MiB. Deleting `rules.json` removes every rule; deleting the violation files only resets the counts. Format and fields: [AI-SAFETY.md](AI-SAFETY.md#output-policy).

### Agent-safety trust store (`data/agent-safety/trust.json`)

The default file of `createTrustStore` (`server/lib/agent-safety/`): trust tiers keyed by stable id with their interaction history, and block fingerprints (hashes only, never message text). Written atomically, 0600. Nothing in the server writes this default file; features pass their own (plugins always get one inside their data directory, such as `data/void-plugin-discord/trust.json`). See [AI-SAFETY.md](AI-SAFETY.md#agent-safety-helpers).

### Plugin workers (`data/plugin-workers/status.json`)

`{ "version": 1, "workers": { "<plugin-name>": { "state", "lastErrorCode", "lastErrorAt", "restarts", "startedAt", "nextRestartAt", "gaveUp", "updatedAt" } } }`, written atomically on every state change of a plugin worker (see [PLUGINS.md](PLUGINS.md#workers-worker-capability)). Error codes only, never messages. `npm run doctor` reads it; the server never reads it back, so deleting it is safe.

### Discord presence bot (`data/void-plugin-discord/`)

| File | Contents |
|------|----------|
| `settings.json` | The owner's settings from the plugin page: on/off (off by default), dry run (on by default), guild id, channel allowlist (empty by default), name, persona template id, whether to store message text (off), live-code announcements (`announce`: `livecode` off by default and the `channelId` to post in), unprompted-message settings (off) and rate-limit sizes. Written atomically, 0600. Never holds the bot token, which is the named secret `void-plugin-discord/DISCORD_BOT_TOKEN` in `secrets.json`. An unreadable file is logged and the safe defaults are used until the next save. |
| `state.json` | Rate-limit buckets (global and per channel) with their refill times, per-channel activity times (last human and bot message, recent bot message times) and per-person counters (first and last seen, message count, last reply; at most 1000 people). Written atomically, 0600, so a restart does not refill the buckets. A corrupt file starts fresh. |
| `trust.json` | Trust tiers the owner set (by Discord user id), the guardian's good and bad counts behind each posture, and blocked message fingerprints (hashes only). Written atomically, 0600. |
| `archive.jsonl` (+ `archive.1.jsonl`) | Append-only, one line per decision: time, code (`reply.sent`, `guard.in.deny`, ...), message, channel and user ids, tier, posture, reason or signal codes, lengths and 16-hex sha256 prefixes of the message and reply. Message and reply text are written only while **Store message text** is on. 0600; rotates to `archive.1.jsonl` at 5 MiB. Messages from channels outside the allowlist, direct messages, the bot's own and blocked people's messages are never written. |

Deleting the directory resets the bot to its defaults (off, dry run, no channels) without touching the token.

### Animation workspace (`data/void-plugin-animation/`)

`creations/<id>.json`, one per creation from the Animation page, written atomically: `id`, `title`, `source` (`skill` or `import`), `skillId`, `skillVersion`, `exampleEdited` (a skill creation rendered from the owner's edit of the example; absent on older creations), `params`, `seed`, `profile`, `assets` (the `id@N` code assets it used), `kind`, `settings` (`width`, `height`, `fps`, `durationSec`, `format`), `codeSha256`, `renderId`, `status` (`rendering`, `rendered`, `failed`, `approved`, `rejected`, `exported`), `progress`, `quality` (`score`, `flashSafe`, `issues`), `error`, `cid` and `gatewayUrl` once exported, `history` (each status change with its time) and the timestamps. An imported HTML sketch also keeps its converted `code` and the import `importNotes`.

`creations/<id>.v<n>.code` is the code the renderer ran for version `n` (UTF-8, written atomically): `v1` is the composed code of the first render, later ones the coder's revisions from an AI review. A creation that has been reviewed also has:

- `versions`: one entry per version, `{ n, renderId, codeSha256, status (rendering, rendered, failed, cancelled), quality, verdict, error, at }`. `verdict` is the reviewer's checked JSON (`pass`, `summary`, `issues`, `fixes`), model text kept as data.
- `version`: the version offered for approval (the latest that rendered flash safe); `renderId`, `quality` and `codeSha256` follow it, and the switch is recorded in `history` as `revise`.
- `review`: the last review, `{ status (running, passed, exhausted, failed, cancelled, interrupted), stage, round, rounds, brief, reviewPreset, coderPreset, error, startedAt, finishedAt }`. A review left running by a restart reads as `interrupted`.

The video is never copied: it is the renderer's file in `data/media/renders/` (see [Renders](#renders)), named by `renderId`. Deleting a creation from the page deletes the render of every version and its code files too; an IPFS pin made by Export stays pinned (see `data/ipfs/`). Deleting the directory forgets every creation but leaves their renders on the Renders page.

### Cards plugin (`data/void-plugin-cards/`)

| Path | Contents |
|------|----------|
| `renders/<id>.png` | A rendered card, written atomically (0600). |
| `renders/<id>.json` | Its record, written after the PNG (0600): `id`, `template`, `theme`, `size`, `width`, `height`, `fields` (the owner's text as typed, before inline tool calls were expanded), `bytes`, `sha256`, `createdAt`, and `requestedBy` (the short name of the plugin that asked for it over the plugin bus, for example `livecode`; absent for cards made on the page). |

Ids are `<base36 time>-<12 hex digits>`. At most 500 renders are kept; the page refuses new renders past that. Deleting a render from the page removes both files; deleting the directory forgets every render.

### Knowledge plugin (`data/void-plugin-knowledge/`)

| File | Contents |
|------|----------|
| `sources.json` | The ledger of reference sources ([README](../plugins/void-plugin-knowledge/README.md)), written atomically (0600), one change at a time: `{ version: 1, sources: [...] }`. Each source: `id` (`src_` + 12 hex digits), `kind` (`wikipedia` or `page`), `title`, `url`, for Wikipedia `lang` and `key` (the article's title key), `addedAt`, `lastCheckedAt`, `lastCheckedRevisionId` (Wikipedia: the revision id the last check found), `archived`, `refresh` (only while the owner has the source checked on a schedule: `{ every: daily|weekly|monthly, nextAt, failures?, lastError?: { message, status, at } }`), and `revisions`, oldest first and never removed. Each revision: `n`, `retrievedAt`, `revisionId` and `revisionTimestamp` (Wikipedia; a page's Last-Modified as `revisionTimestamp`), `permalink`, `license` (`{ title, url }`, Wikipedia), `etag`, `lastModified`, `contentHash`, `chars`, `hiddenRemoved` (hidden and control characters taken out), `truncated` (more than 200 passages), `signals` (injection signal codes found), `changes` (`{ added, kept, replaced, retired }`), `chunks` (`{ memoryId, hash, signals, supersedes? }` per passage, in order), `retired` (memory ids of the previous revision's passages with no successor), `missing` (passages of the previous revision whose memory had been deleted, written again) and `linkErrors` (supersession links that could not be made). |

The passages' text is in the memory graph (scope `plugin:knowledge`, source `web`), not here. **Delete** on the Knowledge page removes a source's entry together with the memories of all its revisions. Deleting the file instead forgets the sources and revisions but leaves their memories in the graph; adding a source again stores a fresh first revision.

### Calendar plugin (`data/void-plugin-calendar/`)

| File | Contents |
|------|----------|
| `events.json` | The owner's events ([README](../plugins/void-plugin-calendar/README.md)), written atomically (0600), one change at a time: `{ version: 1, settings: { timeZone }, events: [...] }`. `timeZone` is the owner's IANA zone (labels, all-day events, chat). Each event: `id` (`evt_` + 12 hex digits), `uid` (its iCalendar UID: `<id>@void-server`, or the imported file's), `title`, `notes`, `allDay`; a timed event `start` and `end` (ISO instants, `end` null for a moment) and `timeZone` (the zone it was entered or imported in); an all-day event `startDate` and `endDate` (`YYYY-MM-DD`, last day inclusive); `source` (`manual` or `ics`), `signals` (injection signal codes of imported text), `createdAt`, `updatedAt`, and `memoryId` and `rememberedAt` once the owner turned it into a memory. A repeating event (its times are its first occurrence's) also has `repeat` (`{ freq, interval, count, until, byDay, byMonth, byMonthDay, wkst }`, `until` a date), `exdates` (skipped occurrence dates), `overrides` (`{ "YYYY-MM-DD": changed occurrence }`: its times, title, notes and signals) and `remembered` (`{ "YYYY-MM-DD": memory id }`); occurrences themselves are never stored, only computed for a window. Events without `repeat` (all those written before 0.21) do not repeat. At most 5,000 events. |
| `subscriptions/subscriptions.json` | The remote calendars the owner subscribes to (0600): `{ version: 1, subscriptions: [...] }`, each `id` (`sub_` + 12 hex digits), `name`, `host`, `tail` (the address's last four characters), `hash` (SHA-256 of the address, cut to 32 hex digits), `every` (`hourly`, `6h`, `daily`, `weekly` or null), `nextAt`, `createdAt`, `refreshedAt`, `failures` and `lastResult` (counts, or the error's message and status). Never the address: that is the named secret `void-plugin-calendar/subscription-<id>` in `secrets.json`. At most 20. |
| `subscriptions/layers/<id>.json` | One subscription's events (0600), replaced on each refresh: `{ version: 1, events: [...] }`, shaped as in `events.json` with `source: "subscription"` and `subscriptionId`; `id` is `evt_` + 12 hex digits of SHA-256 over the address's hash and the event's UID, so it stays the same across refreshes. At most 1,000 (the parser's limit per file). |

A remembered event's memory is in the memory graph (id `mem_cal_` + the event's 12 hex digits, plus `_YYYYMMDD` for one occurrence of a repeating event, source `calendar`, or the untrusted `calendar-import` for an imported event), not here; deleting the event or the file leaves it. Deleting the file forgets every event and resets the time zone to the server's.

### Peer chat (`data/void-plugin-chat/`)

| Path | Contents |
|------|----------|
| `settings.json` | `enabled` (false until the owner turns peer chat on), `inbound` (`verified` or `allowlist`), `maxChars`, `perHour`, and `peers`: per server ID an `allow` (the peer's `publicKey` when it was allowed, `at`) and/or a `block` (`at`). |
| `conversations/<serverId>.json` | One conversation per peer: `serverId`, `peerName` (the peer's advertised name when last seen), `createdAt` and `messages`. A message has `id`, `dir` (`in` or `out`), `text` (cleaned of control, bidirectional and invisible characters) and `at`; a received one also `sentAt`, `transport`, `verified`, `signals` (injection signal codes) and `memoryId` once saved as a memory; one of the owner's `status` (`sending`, `sent`, `failed`), `transport`, `deliveredAt`, `code` and `error`. |

Both are written atomically and owner-only (0600). A conversation keeps at most 2000 messages and the directory at most 200 conversations; past that the page asks for a delete. Deleting a conversation removes its file (the peer keeps its own copy); the per-peer rate counts live in memory. See the [plugin README](../plugins/void-plugin-chat/README.md).

### Live code plugin (`data/void-plugin-livecode/`)

| File | Contents |
|------|----------|
| `state.json` | Written atomically (0600), one serialized change at a time. `session`: `null`, or `{ id, title, openedAt, submissions, obsToken, latest }` where `latest` is the last suggestion approved during this session (`{ id, text, name, approvedAt }`) and `obsToken` is the overlay token. `pending`: suggestions waiting for the operator, `{ id, text, name, signals, submitter, ipHash, at }` (text and name after cleaning, `signals` the injection check's codes, `submitter` the submitter id, `ipHash` a keyed 16-hex hash of the address, never the address). At most 200. `blocked`: `{ submitter, ipHash, at }`, at most 1000. |
| `keys.json` | `{ submitterKey }`: the random key that signs submitter cookies and keys the address hashes (0600), created on first use. Deleting it invalidates every submitter cookie and makes existing blocks match by id only. |

Approved suggestions are not kept here: they are items of the plugin's `approved` queue, `queues/void-plugin-livecode/approved.json` (see [Queues](#queues)), payload `{ text, name, signals, sessionId, edited, submittedAt, approvedAt }`. Closing a session clears `session` and keeps `pending` and `blocked`. Deleting the directory closes the session and forgets pending suggestions and blocks.

### Devtools plugin (`data/void-plugin-devtools/`)

| Path | Contents |
|------|----------|
| `sessions/<id>.json` | One agent console session (directory 0700, file 0600), written atomically when it starts and when it ends: `id`, `preset`, `presetName`, `harness`, `harnessLabel`, `prompt` (as typed), `timeoutMinutes`, `status` (`running`, `done`, `failed`, `timeout`, `cancelled`, `interrupted`), `startedAt`, `endedAt`, `exitCode`, `error`, `output` (stdout and stderr as they arrived, scrubbed of secrets, at most 256 KiB) and `outputTruncated`. |

Ids are `<base36 time>-<6 hex digits>`. The newest 100 sessions are kept; older files are deleted when a session ends. A session still `running` when the server starts again is rewritten as `interrupted`. Deleting the directory forgets the history. The plugin keeps nothing else: processes and git state are read live.

### Image generation (`data/imagegen/`)

| File | Contents |
|------|----------|
| `config.json` | `{ "version": 1, "defaultAdapter", "adapters": { "http-sd" \| "comfy" \| "openai-images": { "enabled", "timeoutMs", "defaults", ... } } }` from Settings › Images, written atomically. Adapter settings are a base URL and model, an uploaded ComfyUI workflow, or the OpenAI model and the *name* of the secret holding the API key (the key itself stays encrypted in `secrets.json`). An adapter section that no longer validates is read as switched off, with a log line. |
| `images/<id>.png\|jpg\|webp` | Generated images, byte for byte as the backend returned them (embedded metadata, provenance data and watermarks are kept). Written through a temp file and renamed. At most 25 MiB each. |
| `images/<id>.json` | Our sidecar, written after the image: `id`, `file`, `mime`, `bytes`, `sha256`, `createdAt`, `adapter`, `model`, `prompt`, `negativePrompt`, `seed`, `params` (size, steps, guidance, count, strength), `initImage` (`mime` and `sha256` of a start image, never its bytes), `jobId` and `source` (`owner` or `plugin:<name>`). |

Deleting an image from the gallery removes both files. Deleting `images/` empties the gallery; deleting `config.json` switches every generator off. See [IMAGEGEN.md](IMAGEGEN.md).

### Fine-tune plugin (`data/void-plugin-finetune/`)

| Path | Contents |
|------|----------|
| `datasets/<id>/train.jsonl`, `val.jsonl` | An exported dataset, one record per line in the chosen format (`chat`, `alpaca` or `sharegpt`). Written to a temp file, fsynced and renamed; 0600 in a 0700 directory. |
| `datasets/<id>/manifest.json` | Name, format, Axolotl type, counts (train, validation, excluded, dropped per reason, secret kinds, untrusted skipped), token estimate, the sources, filters and split (ratio, seed) used, AI rewrite counts, and bytes, lines and sha256 of each JSONL file. Written last, so a dataset with a manifest is complete. |
| `jobs/<id>/job.json` | A training job: state, target, dataset, training form, times, pid, parsed progress, the last 200 log lines (scrubbed), exit code, error, adapter path, ssh host and remote directory or the runner's job id. Never the runner token. Written atomically, 0600. |
| `jobs/<id>/config.yml` | The generated Axolotl config (0600). |
| `jobs/<id>/train.log`, `exit.json` | Output of a local or ssh job and the launcher's exit record (`{ code, signal, endedAt }`), both 0600. |
| `jobs/<id>/out/`, `prepared/` | Axolotl's adapter output and tokenized dataset cache (local jobs only). |
| `jobs/<id>/Modelfile` | Written by **Register with Ollama** (`FROM` base, `ADAPTER` path). |
| `settings.json` | Runner settings: ssh host alias, remote directory, HTTP runner URL. 0600. The runner token is the named secret `void-plugin-finetune/RUNNER_TOKEN` in `secrets.json`. |

Deleting a dataset or a finished job from the page removes its directory; deleting the whole directory removes every dataset, job and runner setting (a job that is still training keeps running until it ends). See the [plugin README](../plugins/void-plugin-finetune/README.md).

### Vocals plugin (`data/void-plugin-vocals/`)

| Path | Contents |
|------|----------|
| `takes/<id>.json` | One take (`take-<yyyymmdd>-<6 hex>`): `status` (`queued`, `rendering`, `done`, `failed`), `text`, `engine`, `voice`, `carrier` (`none`, `synth` with `notes`, `waveform`, `bpm`, or `library` with `trackId`), `vocoder` (`bands`, `formantShift`, `mix`, `peakDb`), `createdAt`, `startedAt`, `finishedAt`, `renderMs`, and once done `durationSec`, `sampleRate` and `size`; `error` when it failed; `libraryTrackId` and `savedAt` once saved to the audio library. Written atomically, 0600. |
| `takes/<id>.wav` | The finished take: mono 16-bit PCM at the speech engine's sample rate. 0600. |
| `settings.json` | `{ "piperModel": "/absolute/path/voice.onnx" }` or `null`. 0600. |

A take left `queued` or `rendering` by a restart is marked `failed` when the plugin loads. Deleting a take from the page removes both files; a copy saved to the audio library stays there. Deleting the directory forgets every take and the Piper setting. See the [plugin README](../plugins/void-plugin-vocals/README.md).

### Blender plugin (`data/void-plugin-blender/`)

| Path | Contents |
|------|----------|
| `renders/<id>.json` | One render (`render-<yyyymmdd>-<6 hex>`). Holds `status` (`queued`, `rendering`, `encoding`, `checking`, `done`, `flagged`, `failed`, `cancelled`), `version`, `scene`, `params` (every parameter of the scene, validated; see the [README](../plugins/void-plugin-blender/README.md#scenes)), `createdAt`, `startedAt` and `finishedAt`. Once finished it also has `renderMs`, `engine`, `blenderVersion`, `file`, `contentType` and `size`, plus `quality`: `{ kind: 'image', passed, issues }` for a still, or `{ kind: 'video', flashSafe, flash, score, issues }` for a video. `error` holds the reason when a render failed or was flagged, and `qualityError` when a still's frame check could not run. Written atomically, 0600. |
| `renders/<id>.png`, `renders/<id>.mp4` | The finished still, or the H.264 video. 0600. A `flagged` video's file is kept but never served. |
| `settings.json` | `{ "blenderPath": "/absolute/path/to/blender" }` or `null`. 0600. |
| `work/<id>/` | A running render's work directory (0700): `job.json` (the validated job, 0600), Blender's `still.png` or `frames/f_0001.png ...`, and `result.json`. It is removed when the render ends, and the whole `work/` directory is cleared when the plugin loads. |

A render left active by a restart is marked `failed` when the plugin loads. Deleting a render from the page removes both of its files. Deleting the directory forgets every render and the Blender path.

### MUD world lab (`data/void-plugin-mud/staging/`, `balance/`)

The rest of `data/void-plugin-mud/` (themes, library, maps, players, games) is listed in the [plugin README](../plugins/void-plugin-mud/README.md#data). The World Lab adds:

| Path | Contents |
|------|----------|
| `staging/<id>/meta.json` | A queued generation: `id` (`stg_<ms>_<hex>`), `seq`, `mapId`, `request` (theme, size, seed, room count, the map it replaces), `status` (`queued`, `running`, `ready`, `failed`, `promoted`), `summary` (rooms, items and NPCs placed, error and warning counts), `error`, and the timestamps. Written atomically. These files are the generation queue: on start, `running` entries go back to `queued`. |
| `staging/<id>/world.json` | The staged world: the map and only its new library entries (items, NPCs, clues). Never read by games. |
| `staging/<id>/report.json` | The world validator's report: counts, issues (code, severity, message, pointer), groups and the reachability analysis. |
| `staging/<id>/backup/` | Written by **Promote** before it changes anything: `<n>.json`, a byte-exact copy of each library file it changed (asset files, the map file, `maps/index.json`), and `manifest.json` (`stagingId`, `createdAt`, and for each file its path relative to the plugin directory, whether it existed and its copy). To roll back by hand, copy each file back (and delete the ones that did not exist). |
| `balance/<runId>.json` | One play-through run (`run_<ms>_<hex>`): the world (source, id, name), policy, seed, step limit, outcome, rooms, softlocks, requirements, loops, economy and the first 300 moves. The newest 200 are kept. |

**Discard** deletes `staging/<id>/` (its backup too). Deleting `staging/` empties the queue and forgets every staged world without touching the library. Deleting `balance/` forgets every run.

### AI usage ledger (`data/ai/usage.jsonl`)

Every AI call (chat, prompt templates, plugin AI, preset tests) appends one JSON line with `fs.appendFile`:

```json
{"ts":"2026-12-10T12:00:00.000Z","preset":"cloud","backend":"openai-api","harness":"direct","model":"gpt-x","feature":"chat","inputTokens":812,"outputTokens":95,"durationMs":1840,"ok":true,"attempts":1}
```

Optional fields: `plugin` (plugin AI calls), `costUsd` (when the backend reports a cost), `errorKind` (failed calls), `fallbackFrom` (the preset that was called when a fallback answered; `preset` is the one that answered), `truncated` (the reply hit the token limit) and `images` (how many images the call carried). Prompt, reply, image and error content are never written. The file is only appended to; delete it to reset the totals. Settings > AI > Usage and `GET /api/ai/usage` read it (see [AI-PROVIDERS.md](AI-PROVIDERS.md#usage-ledger)).

### Response quality (`data/ai/quality.jsonl` and `data/ai/quality/`)

`quality.jsonl` is the owner's quality signals about AI replies, one JSON line per signal, only ever appended:

```json
{"ts":"2026-12-12T09:00:00.000Z","kind":"rating","value":"up","chatId":"<chat id>","messageId":"msg-<uuid>","replyTs":"2026-12-11T18:20:00.000Z","preset":"claude-splash","model":"inkling-2-mini"}
```

`kind` is `rating` (`value` `up`, `down` or `none` for a rating taken back), `branched-from` (the owner forked at this reply) or `re-asked` (the owner used **Try again** on this reply, or forked back to before the question it answered). `replyTs` is when the reply was written; `preset` and `model` are the preset that answered and the model it reported. A later rating of the same reply supersedes the earlier one when the report is built; lines are never edited. Message text is never written. The chat message itself also carries the current `rating` and `ratedAt`. Delete the file to start the signals over.

The server reads the file incrementally (only what was appended since its last read). When it passes 8 MiB it is moved to `quality-<YYYYMMDDTHHMMSS>.jsonl` in the same directory, which keeps the full history and is not read again, and `quality.jsonl` starts over with the newest signal per reply and kind, so the report does not change.

`quality/bench.json` (optional, written by you) replaces the shipped bench prompt set (`data_template/quality/bench.json`): `{ "name", "prompts": [{ "id", "title", "prompt", "rubric" }] }`, 1-20 prompts, ids of lowercase letters, digits and `-`, prompt and rubric up to 4000 characters each. An invalid file is reported, never silently replaced by the shipped set.

`quality/bench/<id>.json` is one bench run (`bench-YYYYMMDD-HHMMSS-<6 hex>`): status (`running`, `done`, `cancelled`, `failed`), start and end times, the prompt set's name, hash, source and size, the candidates and judge (`{ preset, tier }`), and per answer `{ candidate, promptId, ok, model, durationMs, answer | errorKind, error, score?, reason?, judgeError? }`. Answers are kept (up to 20,000 characters each), like chats. The file is rewritten after each answer. `quality/bench/index.json` holds each run's summary without answers (`{ version: 1, runs: { <id>: summary } }`); it is rebuilt from the run files if it is missing or unreadable. The newest 20 runs are kept: starting a run deletes the oldest beyond that. See [AI-PROVIDERS.md](AI-PROVIDERS.md#response-quality).

## Moods

The mood library (Audio › Moods) is `data/audio/moods/<slug>.md`: markdown with `category`, `tags` and `energy` frontmatter, edited in place by `POST /api/audio/moods/update`. The shipped moods live in `data_template/audio/moods/`. At startup (and on the first mood read) every shipped mood missing from `data/audio/moods/` is copied in; a file that is already there is never overwritten, so your edits and your own moods stay as they are and new shipped moods arrive with updates. A shipped mood you delete comes back at the next start; to undo your edits to one, delete the file and restart. Up to v0.18 the moods were tracked in git under `data/audio/moods/`; they are now ignored like the rest of `data/` (the changelog entry for the move says what to do if you had edited any).

## Rendered audio

`POST /api/audio/library/:trackId/render` ([MEDIA.md](MEDIA.md#audio-rendering)) renders a track's code (`data/audio/library/<trackId>.js`) offline to `data/audio/library/<trackId>.wav`: 16-bit PCM, mono or stereo, at the requested sample rate. The file is written as `.<trackId>.<random>.wav.tmp` in the same directory and renamed into place, so a failed render keeps the previous file; deleting the track deletes it too. The track's metadata (`<trackId>.json` and its entry in `index.json`) gets the last render:

```json
"render": {
  "file": "<trackId>.wav", "format": "wav", "size": 5292044,
  "durationSec": 30, "sampleRate": 44100, "channels": 2,
  "codeSha256": "<sha256 of the code rendered>", "renderedAt": "2026-12-11T10:00:00.000Z", "renderMs": 8400,
  "check": {
    "ok": false,
    "issues": [{ "code": "trailing-silence", "message": "The render ends with 4.2 s of silence: ..." }],
    "stats": { "durationSec": 30, "sampleRate": 44100, "channels": 2, "peakDbfs": -1.2, "rmsDbfs": -16.4, "loudnessDb": -13.9,
               "clippedFraction": 0, "dcOffset": 0.0001, "silentFraction": 0.14, "leadingSilenceSec": 0,
               "trailingSilenceSec": 4.2, "nonFiniteSamples": 0 }
  }
}
```

`codeSha256` tells whether the WAV is stale: compare it with the hash of the current `.js`. `engine` and `engineVersion` say which engine rendered it (`"strudel"`, `"1.4.0"`); a render from before engines has neither and was Tone.js. `warnings` (`[{ code, message }]`, present only when there are some) are what the engine noticed without failing: for SuperCollider `events-after-end` and `short-render`.

Every track has an `engine` (`tone`, `strudel` or `supercollider`); a track without the field is `tone`, so tracks from before engines need no migration. Its code file is `<trackId>.js` whatever the engine. A track written on **Audio › Library › New track** has the id `<engine>-<yyyy-mm-dd>-<6 hex>` and `source: "manual"`; replacing a track's code (**Edit**) sets `codeUpdatedAt`, and recomputes the `fingerprint` for Tone.js code (other engines have none).

Where a track's code came from decides whether native SuperCollider runs it ([SECURITY.md](SECURITY.md#supercollider-engine)). A `federation` or `training` track keeps `receivedCodeSha256` (`[<sha256 of the code as received>]`). Saving code in the editor sets `ownerCodeSha256` to the saved code's hash when it differs from every received hash, and to `null` when it is received code saved unchanged. The origin is derived from these and the current code, never stored: `ownerCodeSha256` matching the code, or `source: "manual"` (you); else `source: "federation"` (a peer), `source: "training"` (an AI), anything else unknown. A received track from before these fields counts its code at its first save as received. The library API shows the result as `codeOrigin` on a track read with its code.

### SuperCollider settings

`data/audio/supercollider.json` (written atomically when you change SuperCollider's mode in **Settings › AI › Software**; absent means the defaults):

```json
{ "mode": "docker", "sclang": null, "scsynth": null, "nativeSince": null }
```

`mode` is `docker` (renders in the sandbox image, the default) or `native` (your installed SuperCollider, with the server's permissions; see [MEDIA.md](MEDIA.md#native-mode)). `sclang` and `scsynth` are absolute paths to the programs (checked when saved: executable, named `sclang`/`scsynth`, answering `-v` like SuperCollider), or `null` to find them on `PATH` (and in `/Applications/SuperCollider.app` on macOS). They are host paths: they stay in this file and in the owner-only settings route, and are never put in track metadata, federated or listed by `GET /api/audio/engines`. `nativeSince` is when native mode was turned on. Delete the file to go back to the Docker sandbox. The sandbox image itself lives in Docker (`void-supercollider:local`), not in `data/`; **Remove** in the same card deletes it.

### Audio samples (`data/audio/samples/`)

Sample files for Strudel tracks: a track names `'samples/<file>'` (letters, digits, `.`, `_`, `-`, starting with a letter or digit, at most 127 characters, an audio extension, no subdirectories) and the renderer and the live player send the file with the page. **Audio › Samples** uploads, lists and deletes them ([MEDIA.md](MEDIA.md#samples)); files can also be copied in by hand, and the panel says when a name or a file's content keeps tracks from using it. Each file is the audio as uploaded (at most 16 MiB), with no metadata file beside it: which tracks use a file is read from their code when the list is shown. An upload never replaces a file of the same name, compared without case; hidden files (starting with `.`) and leftover `*.tmp` files are left out of the list. Deleting a file makes the tracks that use it fail their checks with `sample-missing` until a file of that name is back. Files that came with a peer's Strudel track are named `<stem>-<12 hex of their sha256>.<ext>`, and the track's `provenance.samples` says which ([FEDERATION.md](FEDERATION.md#sample-files)).

### Audio engines (`data/vendor/`)

**Settings › AI › Software › Audio engines** installs opt-in engines here ([ADR 0015](decisions/0015-audio-engines.md)); they are separate programs under their own licenses, never part of Void Server.

| File | Contents |
|------|----------|
| `strudel/<version>/strudel.js` | Strudel's self-contained browser build (`@strudel/web`'s `dist/index.js`), AGPL-3.0-or-later |
| `strudel/<version>/LICENSE`, `package.json` | The package's license text and manifest, as published |
| `strudel/<version>/SOURCE.txt` | Where the corresponding source is (`https://codeberg.org/uzu/strudel`), the package, version and tarball URL |
| `strudel/<version>/install.json` | `{ name, package, version, license, source, tarball, integrity, files: { <name>: <sha256> }, installedAt }` |

The install writes into `strudel/.install-<random>/` and renames it to `<version>` once every file has passed its hash, so a failed install leaves nothing half-written; other versions are removed. **Remove** (or deleting `data/vendor/strudel/`) uninstalls it; tracks are kept. Snapshots and backups copy it with the rest of `data/`. A file that is missing or changed shows Strudel as **Damaged** until it is installed again.

A track's id is its file name, so the library accepts only plain ids (`[A-Za-z0-9_-]`, at most 80 characters) and answers `400 Invalid track id` for anything else. An index entry with another id (left by an import from before ids were checked) can still be deleted; only the entry is removed.

A **track received from a peer** has the id `fed_<24 hex>` (a hash of the sending server's id and the track's id there; older imports are `fed_<server>_<remote id>`), `source: "federation"`, and two more fields:

```json
"provenance": { "sourceServerId": "void-b2c3d4e5", "originalId": "training-2026-02-02-abc123-000", "contentHash": "<sha256>",
                "importedAt": "2026-12-11T10:00:00.000Z", "importedBy": "<this server's id>", "signer": "<wallet that signed it>" },
"review": { "status": "pending" }
```

`review` becomes `{ "status": "approved", "approvedAt": "..." }` when you approve the track; until then (and for a `federation` track with no `review` at all) it is not played, rendered or exported. See [FEDERATION.md](FEDERATION.md#sharing-audio).

A plugin with the `audio` capability can add **audio-only tracks** ([PLUGINS.md](PLUGINS.md#audio-library-audio-capability)): `<trackId>.wav` (written atomically) and `<trackId>.json`, with no `.js`. The id is `<plugin short name>-<yyyymmdd>-<6 hex>`, `source` is `plugin:<plugin name>`, and `render` has `file`, `format`, `size`, `sampleRate`, `channels`, `renderedAt` and `check` but no `codeSha256` or `renderMs`. They play and analyse like any rendered track; there is nothing to re-render, and federation export skips them (it only exports tracks with code). The issue codes and statistics are listed in [MEDIA.md](MEDIA.md#checks-of-the-result). Queued, running and failed renders live only in memory.

## Soundtrack analysis

`GET /api/audio/library/:trackId/analysis` (owner only) turns a library track's rendered audio into per-frame data for audio-reactive visuals. The audio is `data/audio/library/<trackId>.<ext>`, next to the track's `.json` and `.js`; the first of `wav`, `flac`, `mp3`, `ogg`, `opus`, `m4a`, `aac` that exists is used. WAV (PCM 8/16/24/32-bit, float 32, extensible) is decoded in JS; other formats need ffmpeg on the PATH or in `data/bin/` (else `415`). Files over 256 MiB answer `413`, and only the first 330 seconds are analysed. The answer is `{ success, cached, analysis }`.

Results are cached as `data/audio/analysis/<sha256 of the audio bytes>.json` (written atomically), so a re-rendered file gets a fresh analysis and an unchanged one is served from the cache. An entry with another `kind` or `version` is recomputed. The cache holds nothing that cannot be rebuilt: delete the directory to clear it.

```json
{
  "kind": "void.soundtrack-analysis", "version": 1, "encoding": "base64",
  "sampleRate": 44100, "durationSec": 8, "truncated": false,
  "frameRate": 30, "frameCount": 240, "fftSize": 2048, "waveformPoints": 32, "levelFloorDb": -60,
  "bands": [{ "id": "sub", "label": "Sub", "lowHz": 20, "highHz": 80 }, "..."],
  "planes": { "level": "<base64>", "peak": "...", "waveform": "...", "sub": "...", "bass": "...", "lowMid": "...", "mid": "...", "presence": "...", "air": "..." }
}
```

- **Frames:** frame `i` covers samples `[round(i * sampleRate / frameRate), round((i + 1) * sampleRate / frameRate))` of the mono mixdown, so frame `i` is the video frame shown at `i / frameRate` seconds. The last frame may be partial.
- **Planes:** each is base64 of one unsigned byte per frame (`frameCount` bytes), except `waveform` (`frameCount * waveformPoints` bytes, frame-major).
- **`level`:** the frame's RMS in dB, mapped from `[levelFloorDb, 0]` to `0..255` (`db = levelFloorDb * (1 - value / 255)`; 0 means at or below the floor). A full-scale sine reads about 242 (-3 dB).
- **`peak`:** the largest absolute sample, linear, `0..255`.
- **`waveform`:** the frame split into `waveformPoints` slices, each the signed sample with the largest magnitude in it (so transients survive), stored as `127 + round(v * 127)`: 127 is zero, 0 is -1, 254 is +1.
- **Bands** (`sub` 20-80 Hz, `bass` 80-250, `lowMid` 250-800, `mid` 800-2500, `presence` 2500-6000, `air` 6000-16000): the mean power of the band from a Hann-windowed FFT of `fftSize` samples (the smallest power of two of at least 256 and `sampleRate / 24`) centred on the frame, on the same dB scale as `level`, so a full-scale sine reads about the same in its band as in `level`. A band above the Nyquist frequency reads 0.

Server code can use `server/lib/audio/soundtrack-analysis.js` directly: `analyzeSamples(samples, sampleRate, { frameRate, waveformPoints, maxSeconds })` and `analyzeWavFile(path)` return the planes as `Uint8Array`s, `serialize(analysis)` gives the JSON above and `decode(json)` turns it back. `server/lib/audio/wav.js` has `parseWav(buffer)` and `encodeWav({ sampleRate, samples })` (mono) or `encodeWav({ sampleRate, channelData: [left, right] })`. In the browser, decode a plane with `Uint8Array.from(atob(plane), c => c.charCodeAt(0))`.

## Renders

`data/media/renders/` holds the output of the media renderer ([MEDIA.md](MEDIA.md#renderer)): `<id>.mp4`, `<id>.webm`, `<id>.gif` or `<id>.png`, and `<id>.json` with the render's input (without the code), the code's sha256, size, duration and the quality-check results (`flashSafe`, `quality`). A render exists once its `.json` is written; the media file is renamed into place just before. Jobs build their files in `.tmp/<id>/`, which is removed when the job ends and cleared when the first job after a restart begins. Delete a render from the Renders page or with `DELETE /api/media/renders/:id`; deleting the files by hand works too. Queued, running and failed jobs live only in memory.

## Snapshots

The scheduled backup job (Settings → Jobs, configured under Memories → Maintenance) takes a **full snapshot**: a copy of `data/` plus a Neo4j export, so wallets, `.owner-key`, `.secret-key`, `secrets.json`, chats, prompts, AI settings and plugin data are backed up together with the graph. **Take Snapshot** in the Maintenance tab (or `POST /api/backup/snapshots`) takes one now.

```
<snapshot root>/
├── 2026-12-10T02-00-00-000Z/     # one snapshot; the id is its UTC start time
│   ├── manifest.json             # files, Neo4j export, totals, verification, mirror result
│   ├── data/...                  # copy of data/ minus the excludes
│   └── neo4j/backup_<ts>.json    # the Neo4j export taken with it (absent when Neo4j was down)
└── .partial-<id>/                # a snapshot being written; never listed, removed if left by a crash
```

- **Location:** `snapshots.path` in `backup.json` when set; otherwise beside the Neo4j exports (`data/backups/snapshots/` by default, or `<backupPath>/snapshots` when `backupPath` does not end in `neo4j`). A snapshot never includes its own directory, the Neo4j export directory or the mirror, even when they are inside `data/`.
- **Manifest:** every file's relative path, size, mode, mtime and SHA-256; the app version, creation time and reason (`manual`, `scheduled`, `pre-restore`); the exclude list; the Neo4j export's file name and SHA-256 (or why it was skipped); totals (files, bytes, hard-linked, copied, skipped); and the last verification.
- **Hard links:** a file whose size, mtime and SHA-256 match the previous verified snapshot is hard-linked to it instead of copied, so unchanged files take no extra space. When linking fails (another filesystem) the file is copied.
- **Excludes:** logs (`logs/`, `*.log`), caches (`cache/`, `.cache/`), temp files (`tmp/`, `temp/`, `*.tmp`, `*.swp`, `.DS_Store`), `node_modules/`, previous backups (`/backups/`), run-time locks (`/scheduler/locks/`, `/migrations/.lock`), service stores (`/neo4j/`, `/ipfs/temp/`, `/ipfs/blocks/`, `/ipfs/datastore/`, `/models/models/`) and browser profile caches (`Cache/`, `Code Cache/`, `GPUCache/`, `ShaderCache/`, `GrShaderCache/`, `GraphiteDawnCache/`, `DawnCache/`, `CacheStorage/`, `component_crx_cache/`, `Singleton*`). Add your own in `snapshots.exclude`. A pattern containing a `/` before its end is anchored at the data root, otherwise it matches a name at any depth; a trailing `/` matches directories only; `*` and `?` stay within one path segment. Symlinks are never followed; they are listed as skipped in the manifest.
- **Neo4j down:** the data snapshot is taken anyway and the manifest marks the Neo4j part `skipped` with the reason.
- **Neo4j export:** `backup_<ts>.json` (format 1.2, `server/services/neo4j-export.js`) holds users, memories, conversations, federation peers, contributors, voters and memory sync state, with their `INTERACTED_WITH`, `MENTIONS`, `RELATES_TO`, `CITES`, `TRUSTS`, `SHARED` and `VOTED` relationships. A failed read fails the export instead of writing a partial file, and old exports are compressed and pruned only after a good one. Exports from earlier versions still restore. One backup, snapshot or restore runs at a time; another is refused with 409.
- **Verification:** after every snapshot each file is re-hashed against the manifest (missing, changed and extra files are reported) before the snapshot becomes visible. **Verify** (`GET /api/backup/snapshots/:id/verify`) repeats the check on demand.
- **Retention:** after each verified snapshot, snapshots outside `keepLast` (newest N), `keepDaily` (newest of each of the last N days) and `keepWeekly` (newest of each of the last N ISO weeks, UTC) are deleted. The newest snapshot and one being written are never deleted.
- **Restore:** **Dry Run** lists the files a restore would add or update and those in `data/` the snapshot does not have. **Restore** (you type the snapshot id to confirm) verifies the snapshot, takes a `pre-restore` safety snapshot of the current `data/`, then copies files back with their recorded modes. Files not in the snapshot are kept unless you tick the delete option. The append-only audit log (`audit/`) is backed up but never rewritten or deleted by a restore. Published records (`federation/records/`) and plugin statements (`federation/plugin-statements/`) are append-only too: a restore adds the record files `data/` lacks, never overwrites or deletes one that is there, and appends to `log.jsonl` and the burn ledger `burns.jsonl` the snapshot's lines they do not have; the dry run lists those logs with the number of lines it would gain, and record files that differ from the snapshot's as left alone. The result, the `backup.snapshot.restore` audit entry and the result line on the page give the number of log lines merged (`mergedLines`); the result's `records` gives the number of own records and whether their re-pin started (`{ own, repin: 'started' | 'none' | 'skipped', reason }`, or `{ error }` when the store could not be reloaded). Neo4j is never restored from here: the response names the export taken with the snapshot, which you restore under Restore from Backup. Restart void-server afterwards so services reload the restored files.
- **Mirror:** with `mirror.path` set (an absolute, existing, writable directory outside `data/` and the snapshot root), each verified snapshot is copied there too, hard-linking unchanged files to the mirror's previous snapshot, with its own retention. A failed mirror is reported in the status and the manifest; the snapshot itself still counts as successful.

`backup.json` settings (defaults shown; older files pick them up automatically):

```json
{
  "snapshots": { "path": null, "keepLast": 5, "keepDaily": 7, "keepWeekly": 4, "exclude": [] },
  "mirror": { "path": null, "keepLast": 5, "keepDaily": 14, "keepWeekly": 8 }
}
```

## For Plugin Developers

Plugins should store user data in `data/<plugin-name>/`, NOT inside the plugin directory.

### Example

```javascript
// server/index.js
module.exports = async function plugin(app, ctx) {
  // ctx.dataDir is data/<plugin-name>/, created by the loader
  const settingsFile = ctx.lib.resolveInside(ctx.dataDir, 'settings.json');
  const settings = await ctx.lib.readJson(settingsFile, {});
  // ... write with ctx.lib.writeJsonAtomic(settingsFile, next)
};
```

Never build the path from `__dirname` or `process.cwd()`: `VOID_DATA_DIR` can move the data directory. See [Plugin Data Storage](PLUGINS.md#plugin-data-storage).

### Migration Pattern

If your plugin previously stored data inside its own directory, or needs to change the shape of what it stores, ship a numbered migration in the plugin's `migrations/` directory instead of migrating on load. See [Plugin data migrations](PLUGINS.md#data-migrations).

## Migrations

Changes to the layout or shape of stored data ship as numbered migrations. Every install applies the same migrations in the same order exactly once, and records which ones it applied.

### When they run

- **Startup:** `server/index.js` applies the pending core migrations (`scripts/migrations/`) before any service module loads, so no service reads data in an old layout. Startup waits for them to finish. They run in a child process (`node scripts/migrate.js --core`) because the services read their data as soon as they are required.
- **Plugin load:** a plugin's own migrations run just before its code loads and its routes mount (see [PLUGINS.md](PLUGINS.md#data-migrations)).
- **By hand:** `npm run migrations` (below).

### Commands

```bash
npm run migrations                  # apply pending core and plugin migrations
npm run migrations -- --status      # list applied and pending migrations
npm run migrations -- --dry-run     # list what would run; changes nothing
npm run migrations -- --core        # core migrations only
```

All of them use `VOID_DATA_DIR` like the server. Exit codes: `0` success, `1` a migration failed (or the set is invalid, or another run holds the lock), `2` bad arguments.

### Ledger

`data/migrations/applied.json` lists every applied migration. It is written atomically after each migration succeeds:

```json
{
  "version": 1,
  "applied": [
    { "namespace": "core", "id": "001-backup-files-to-data-dir", "appliedAt": "2026-12-10T09:00:00.000Z", "durationMs": 3, "appVersion": "0.18.0" },
    { "namespace": "void-plugin-example", "id": "001-split-settings", "appliedAt": "2026-12-10T09:00:01.000Z", "durationMs": 12, "appVersion": "0.18.0", "pluginVersion": "1.2.0" }
  ]
}
```

`namespace` is `core` or the plugin name, so a core migration and a plugin migration may share an id. A ledger that is not valid JSON stops every run (running every migration again would not be safe): repair it by hand. Deleting an entry makes that migration run again on the next start.

### Lock

While a run applies migrations it holds `data/migrations/.lock`, which contains `{ "pid": ..., "startedAt": ... }`. Another run that finds the lock:

- refuses with a clear message when that pid is still running;
- takes the lock over, with a log line, when the pid is gone (for example after a crash). A lock carrying the runner's own pid also counts as stale, since a container restart can reuse the pid.

Runs inside one process (several plugins loading) wait for each other instead. A run with nothing pending never takes the lock.

### When a migration fails

The run stops at the first failure: the failing migration is not recorded, later ones do not run, and the error names the migration and the cause. Fix the cause, then run `npm run migrations` again; the failed migration runs again from the start.

At startup a failure does not crash the server (PM2 would only restart it into the same failure). It comes up in **degraded mode** instead: the log says what failed, `/health` reports `"status": "degraded"`, core services and plugins are not started, and data APIs answer `503`. Owner sign-in, PM2 logs and restart, and the version/update routes stay available, so the owner can read the logs and recover from the browser. Nothing reads or writes data in a half-migrated layout meanwhile: a service creating fresh default files would otherwise hide data that a migration has not moved yet. After `npm run migrations` succeeds, restart void-server.

A failing plugin migration only skips that plugin; the server and other plugins start normally.

### Writing a migration

Add a file `scripts/migrations/NNN-short-name.js` with the next free number (three or more digits, lower-case kebab-case name):

```javascript
// Explain why the migration exists and what layout it expects.
const path = require('path')

module.exports = {
  id: '012-rename-chat-title-field',          // must equal the file name without .js
  description: 'Rename chat "name" to "title"',
  async up ({ dataDir, appDir, log, readJson, writeJsonAtomic, updateJson }) {
    const file = path.join(dataDir, 'chat-index.json')
    const index = await readJson(file, null)
    if (!index || index.title !== undefined) return     // nothing to do: missing or already current
    const { name, ...rest } = index
    await writeJsonAtomic(file, { ...rest, title: name })
    log.info(`✏️ Renamed chat index field name -> title`)
  }
}
```

| ctx field | Description |
|-----------|-------------|
| `dataDir` | The data directory (`VOID_DATA_DIR`); for plugin migrations, `data/<plugin-name>/` |
| `appDir` | Core only: the install directory, where pre-v0.8 data lived (`VOID_MIGRATIONS_APP_DIR` overrides it, which the boot smoke test uses) |
| `pluginDir` | Plugin only: the plugin's own directory |
| `namespace` | `core` or the plugin name |
| `log` | `info`, `warn`, `error` |
| `readJson`, `writeJsonAtomic`, `updateJson` | The crash-safe JSON helpers from `server/lib/atomic-json.js` |

Rules:

- **Idempotent.** Running a migration again on data it already migrated (or on a fresh install) must change nothing. The ledger normally prevents a second run, but a restored backup, a deleted ledger or a crash between the work and the ledger write can repeat it.
- **Never overwrite** newer data: check before you write, and leave the old copy in place when the target already exists.
- **Throw on real problems.** Don't swallow errors: a throw stops the run and is reported.
- **Never edit a released migration.** Installs that already applied it will not run it again; add a new one instead.
- Only `NNN-name.js` files directly in the directory are migrations. Other `.js` files there are rejected, so put shared helpers in a subdirectory (`scripts/migrations/lib/`). Every file is checked before anything runs: a malformed file (bad name, `id` that does not match, no `description`, no `up` function, a load error) or two files with the same number stop the whole run.
- Test each migration in `tests/unit/` on a fixture of the old layout and on an already-current layout (see `tests/unit/legacy-migrations.test.js`).

## Core migrations

| Id | What it does |
|----|--------------|
| `001-backup-files-to-data-dir` | Moves `config/backup.json`, `config/backup-history.json` and `backups/` into the data directory |
| `002-browsers-to-data-dir` | Moves browser profiles from `config/browsers/` to `data/browsers/` |
| `003-chats-to-data-dir` | Moves chats from `config/prompts/chats/` to `data/chats/` |
| `004-memories-to-data-dir` | Moves memory files from `config/memories/` to `data/memories/` |
| `005-prompts-to-data-dir` | Moves `templates.json` and `variables.json` from `config/prompts/` to `data/prompts/` |
| `006-wallets-to-data-dir` | Moves wallet files from the old wallet plugin directory to `data/wallets/` |
| `007-neo4j-config-to-data-dir` | Moves `config/neo4j.json` into the data directory |
| `008-plugin-config-to-data-dir` | Copies `config/plugins.json` to `data/config/plugins.json` and keeps the old file as `config/plugins.migrated.json` (see [Plugin config](#plugin-config)) |
| `009-known-token-logo-paths` | Rewrites `/wallet/assets/` token logo paths in `wallets/known-tokens.json` to `/tokens/`, where the logos are served now; other entries and fields are left alone |
| `010-ai-providers-to-data-dir` | Copies `config/ai-providers.json` to `data/ai-providers.json` (an existing one wins) and keeps the old file as `config/ai-providers.migrated.json` |
| `011-reset-legacy-verified-peers` | Puts federation peers that a release up to 0.17.5 marked `verified` without checking a signature back to `seen`, with a `reverify` note, until they are verified again (see [Federation peers](#federation-peers-datafederationpeersjson)) |

### Migration from v0.7.x

Earlier versions kept data in `config/`, `backups/` and the old wallet plugin directory. Migrations `001` to `008` and `010` move it into the data directory at startup. Each one moves only what is missing in the data directory and leaves the old copy otherwise. Run `npm run migrations` to apply them without starting the server. `009` and `011` change stored values in place instead of moving files.
