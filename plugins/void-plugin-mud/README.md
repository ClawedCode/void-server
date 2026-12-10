# void-plugin-mud

Game-master studio for AI-narrated MUD dungeon games: themes, maps, library content, players and rendered turn cards. A core plugin mounted at `/mud` (API at `/api/mud`).

The plugin touches void-server only through the `ctx` passed to its server entry. It declares the `ai`, `render`, `broadcast` and `walkthrough` capabilities, and every `/api/mud` route requires the owner key.

## Using it

1. **AI preset**: the plugin generates with the preset assigned to chat in Settings ▸ AI (see `docs/AI-PROVIDERS.md`). Every AI action answers `503 AI provider unavailable: <reason>` and shows a toast when that preset is missing or not ready; nothing is written in that case, and no other preset is used. The plugin picks the preset's `light`, `medium` or `deep` model per stage (narration and refinement use `deep`, validators `light`).
2. **Owner key**: the whole `/api/mud` router needs it. A browser on the server machine unlocks automatically; others paste the key from `data/.owner-key` into the unlock dialog (see [docs/REMOTE-ACCESS.md](../../docs/REMOTE-ACCESS.md)).
3. **Build or reuse a world**: themes, maps (library or procedural), templates, items, clues, encounters, locations and invitations are under the MUD sidebar section. Starter content is seeded on first load.
4. **Players**: create host (game master) and player personas under Players; avatars are PNG/JPEG/WebP uploads up to 2 MB.
5. **Play**: on the Dashboard create a game (theme, host, player, map, seed). Turn 1 is the invitation response plus the opening narration; each later turn is a player action plus narration. Use Next Turn or Auto-play, and edit, regenerate or rewind any message. A second action on a busy game answers `409 Game is busy`; malformed model output answers 502 and leaves the game unchanged. Games end on death, exit or boss victory.
6. **Cards**: every turn renders to a 1080x1350 HTML card and PNG under `games/<id>/renders/`. If chromium is unavailable the HTML is still saved and the PNG endpoint answers `503 Renderer unavailable: ...`.

The prompt files are in `server/prompts/` and the stage table (model tier, JSON output) in `server/ai/stages.js`.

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

## Starter content

On load, each file under `starter/` is copied to the same path in the data directory **once**: only if that file does not exist yet and it is not already listed in `.starter-seeded.json` (the seed marker in the data directory). User edits are never overwritten, files you delete stay deleted, and starter files added in a later version still arrive once. To restore a starter file, remove its path from `.starter-seeded.json` and restart.

Starter content ships five themes (terminal, lovecraftian, void, backrooms, glitch), theme CSS and animations, templates, items/encounters/locations/clues, invitations, two library maps, and two example players (Narrator, Adventurer) with generic persona prompts.

## Development

```bash
npm run test:unit      # includes plugins/void-plugin-mud/tests
npm run leak-check     # scans tracked files for private details
```

Copy `.leakcheck.local.example` to `.leakcheck.local` (gitignored) and list private literals (handles, persona names, repository names) one per line; they are checked against this plugin's files.
