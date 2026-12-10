# void-plugin-mud

Game-master studio for AI-narrated MUD dungeon games: themes, maps, library content, players and rendered turn cards. A core plugin mounted at `/mud` (API at `/api/mud`).

The plugin touches void-server only through the `ctx` passed to its server entry. It declares the `ai`, `render`, `broadcast` and `walkthrough` capabilities, and every `/api/mud` route requires the owner key.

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
