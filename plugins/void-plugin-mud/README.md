# void-plugin-mud

Game-master studio for AI-narrated MUD dungeon games: themes, maps, library content, players and rendered turn cards. A core plugin mounted at `/mud` (API at `/api/mud`).

The plugin touches void-server only through the `ctx` passed to its server entry. It declares the `ai`, `render`, `broadcast`, `walkthrough` and `worker` capabilities, and every `/api/mud` route requires the owner key.

## Using it

1. **AI preset**: the plugin generates with the preset assigned to chat in Settings ▸ AI (see `docs/AI-PROVIDERS.md`). Every AI action answers `503 AI provider unavailable: <reason>` and shows a toast when that preset is missing or not ready; nothing is written in that case, and no other preset is used. The plugin picks the preset's `light`, `medium` or `deep` model per stage (narration and refinement use `deep`, validators `light`).
2. **Owner key**: the whole `/api/mud` router needs it. A browser on the server machine unlocks automatically; others paste the key from `data/.owner-key` into the unlock dialog (see [docs/REMOTE-ACCESS.md](../../docs/REMOTE-ACCESS.md)).
3. **Build or reuse a world**: themes, maps (library or procedural), templates, items, clues, encounters, locations and invitations are under the MUD sidebar section. Starter content is seeded on first load.
4. **Players**: create host (game master) and player personas under Players; avatars are PNG/JPEG/WebP uploads up to 2 MB.
5. **Play**: on the Dashboard create a game (theme, host, player, map, seed). Turn 1 is the invitation response plus the opening narration; each later turn is a player action plus narration. Use Next Turn or Auto-play, and edit, regenerate or rewind any message. A second action on a busy game answers `409 Game is busy`; malformed model output answers 502 and leaves the game unchanged. Games end on death, exit or boss victory.
6. **Cards**: every turn renders to a 1080x1350 HTML card and PNG under `games/<id>/renders/`. If chromium is unavailable the HTML is still saved and the PNG endpoint answers `503 Renderer unavailable: ...`.

The prompt files are in `server/prompts/` and the stage table (model tier, JSON output) in `server/ai/stages.js`.

## World Lab

**MUD ▸ World Lab** (`/mud/world`) has two tabs.

### Staging: batch generation with review

Queue up to 10 worlds at a time (theme, size, room count, first seed, and optionally a library map of the same theme to replace). Each one is a procedural map plus the enricher, then one AI call (`mudWorldDress`, the preset's `medium` model) that names and describes the rooms and adds up to 10 new items and NPCs. Up to 20 worlds can wait or run at once; a full queue answers 429.

- **Background, one at a time.** The plugin's worker runs the queue, so it needs the Plugin workers feature (Settings ▸ Features). The queue is the set of `staging/<id>/meta.json` files. After a restart, an entry that was generating goes back into the queue and runs again. Stopping the worker abandons the running world without writing a result.
- **Untrusted output.** The reply is parsed from fenced JSON and checked against a strict schema: unknown keys (including `__proto__`), unsafe ids, out-of-range numbers, bad dice, unknown effects, over-long text, duplicates and too many entries all fail the entry with the reason. Nothing is evaluated. New entries never overwrite library ids; a clashing id gets a `_2` (`_3`, ...) suffix.
- **Nothing touches the library until you promote.** Each result is stored under `staging/<id>/` with the validator report. The review shows rooms, exits, items, NPCs and clues added, removed or changed against the library (or against the map it replaces), and the report grouped by rule.
- **Promote** writes the map (a new `map_<stagingId>`, or the replaced map, keeping its name, notes, tags and use count), merges the new items and NPCs into the library, and updates the map index. All of it runs under one lock. First every file it will change is copied to `staging/<id>/backup/` with a `manifest.json`. If any write fails, every file is restored byte for byte and the request answers 500. A world with validator errors is promoted only with `acceptErrors: true`, and the page asks you to type `promote`.
- **Discard** deletes `staging/<id>/` (and its backup, if it was promoted). It answers 409 while that world is generating.

Promote and discard are recorded in the audit log as `plugin.mud.staging.promote` and `plugin.mud.staging.discard`.

### Balance: play-throughs and the validator

Pick a world (a library map or a generated staged world), a policy, a seed and a step limit (at most 2000). A headless runner drives the game engine without AI. The same world, policy and seed always give the same run. Policies:

| Policy | Plays by |
|--------|----------|
| `explorer` | visiting every reachable room, then heading for the nearest goal |
| `completionist` | the same, also searching every room and fighting every NPC for loot |
| `speedrunner` | the shortest path to the nearest goal |
| `random` | seeded random moves, searches, rests, fights and flights |

In a fight every policy drinks a healing item when low and uses a light source against a light-vulnerable NPC (or flees when it has none); all but `random` also rest whenever hurt. A run records its outcome (victory, death, softlock, max steps), steps and steps to completion, rooms reached against the total, rooms not visited, unreachable rooms, rooms only reachable past a goal, softlocks (no way forward, no exits, or a stall), static softlock rooms, item requirements with no source (or a source only behind their own gate), loops (repeated states, most-entered room), and economy figures (XP, currency, items found and used, damage, healing, combat rounds, NPCs defeated, final level and HP). The first 300 moves are kept. Runs are stored under `balance/` (the newest 200). The Runs table compares any two.

**Validate world** shows the validator report for the chosen world. Every issue has a code, a severity, a message and a pointer (room, exit, item or NPC). Errors block promotion:

| Code | Severity | Finds |
|------|----------|-------|
| `start-missing` | error | No start room, or a start that is not a room |
| `exit-missing-room` | error | Exits to rooms that do not exist |
| `exit-unknown-room` | error | Navigation listed for rooms that do not exist |
| `room-unreachable` | error | Rooms no exit chain from the start reaches (orphans) |
| `duplicate-id` | error | Rooms or library entries sharing an id |
| `item-unknown` | error | Rooms holding items the library does not have |
| `encounter-unknown` | error | Rooms holding NPCs the library does not have |
| `clue-unknown-room` | error | Clues revealing rooms that do not exist |
| `requirement-missing` | error | An NPC that needs a light source when no room holds one |
| `requirement-behind-gate` | error | A light source that is only reachable past the NPC that needs it |
| `goal-unreachable` | error | No exit or boss room can be reached |
| `softlock-room` | error | Reachable rooms from which no goal can be reached any more |
| `room-beyond-goal` | warning | Rooms only reachable through a goal room (finishing ends the game first) |
| `exit-one-way` | warning | Exits with no way back |
| `exit-direction-mismatch` | warning | Exits whose way back is not the opposite direction |
| `exit-not-walkable` | warning | Exits in directions the engine cannot walk (only north, south, east and west move) |
| `npc-unknown-ref` | warning | NPC loot or minions naming unknown items or NPCs |
| `npc-text-unknown-room` | warning | NPC text naming rooms that do not exist |
| `text-empty` | warning | Empty room names or descriptions |
| `text-too-long` | warning | Names over 80 or descriptions over 1200 characters |
| `goal-missing` | warning | No exit or boss room at all (a run can then only end by death or the step limit) |

Reachability follows the engine: only north, south, east and west exits are walkable, an undefeated NPC blocks the way on, and a light-vulnerable NPC needs a light item picked up earlier.

### Test seam

`VOID_MUD_FAKE_AI=1` makes batch generation answer with a fixed test dressing (`tests/support/fake-world-ai.js`) instead of calling the AI provider. It is off unless the variable is set, and the server logs a warning and the Staging tab shows a **Test AI** banner while it is on. It is for browser checks on a throwaway server; never set it on a real install.

## Walkthrough

`walkthroughs/mud-demo.json` is a read-only scenario (new terminal game, three turns, every card) driven through the dashboard's bridge actions `mud.selectGame`, `mud.newGame`, `mud.nextTurn`, `mud.showTurn`, `mud.regenerateNarration` and `mud.showRender`. Run it from `/walkthroughs`; see [docs/WALKTHROUGHS.md](../../docs/WALKTHROUGHS.md).

## Data

All data lives in `data/void-plugin-mud/` (see `server/data-dirs.js`):

| Path | Contents |
|------|----------|
| `themes.json` | Theme definitions (atmosphere, vocabulary, currency, animation) |
| `templates.json` | Map layout templates |
| `assets/{items,encounters,locations,clues}.json` | Library content |
| `invitations.json` | Invitation texts |
| `maps/index.json`, `maps/<theme>/<id>.json` | Saved map templates |
| `themes/css/*.css`, `themes/animations/*.js` | Theme styles and turn-card animations |
| `players/<id>.json`, `avatars/` | Player records and uploaded avatars |
| `games/<gameId>/` | Game state, turns, messages and renders |
| `staging/<id>/` | Staged worlds: `meta.json` (request, status, summary), `world.json`, `report.json`, and `backup/` after a promotion |
| `balance/<runId>.json` | Stored play-through runs (newest 200 kept) |

## Starter content

On load, each file under `starter/` is copied to the same path in the data directory **once**: only if that file does not exist yet and it is not already listed in `.starter-seeded.json` (the seed marker in the data directory). User edits are never overwritten, files you delete stay deleted, and starter files added in a later version still arrive once. To restore a starter file, remove its path from `.starter-seeded.json` and restart.

Starter content ships five themes (terminal, lovecraftian, void, backrooms, glitch), theme CSS and animations, templates, items/encounters/locations/clues, invitations, two library maps, and two example players (Narrator, Adventurer) with generic persona prompts.

## Development

```bash
npm run test:unit      # includes plugins/void-plugin-mud/tests
npm run leak-check     # scans tracked files for private details
```

Copy `.leakcheck.local.example` to `.leakcheck.local` (gitignored) and list private literals (handles, persona names, repository names) one per line; they are checked against this plugin's files.
