---
section: Fixes
---
- **Plugin management routes** - The `/api/plugins` routes move from `server/index.js` to `server/routes/plugins.js` with the same URLs, responses and owner checks. Client rebuild events (`plugin:rebuild:complete`/`failed`) now reach owner sockets only, and enabling or disabling a plugin no longer rebuilds the client in Docker: the bundle holds every installed plugin whether it is enabled or not, and the change applies on restart as before.
- **Plugin mount paths are validated** - Saving a plugin's configuration with a new mount path now requires one URL segment of letters, digits, `-` or `_` that no core page or API (`/settings`, `/api`, `/assets` and so on) and no other plugin uses; anything else answers 400 and nothing is saved.
- **Server log streaming under PM2** - The Logs viewer's server stream reads only the end of `logs/server-out.log` at startup and then only new lines, without blocking the server, and keeps following the file after it is rotated or truncated.
- **Rebuild hint matches the install** - A plugin page missing from the client bundle shows the rebuild command for the way void-server runs (Docker, the Vite dev server under PM2, or a built client under PM2) instead of always the Docker one.
- **Dead code removed** - The unused `CONTENT_DIR` default (and its `.env.example` entry), a duplicate pair of plugin config helpers and an unused nav-config helper are gone from `server/index.js`.
