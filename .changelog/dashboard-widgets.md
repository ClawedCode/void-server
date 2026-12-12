---
section: Added
---
- **Dashboard widgets and an editable layout** - Plugins can add dashboard widgets through a `widgets` list in their manifest (validated at load; bad entries are skipped with a warning), and the dashboard's own cards are widgets too. **Edit layout** on the dashboard shows or hides, reorders (drag and drop or arrow buttons) and resizes them, with Reset to default; the layout is saved server-side in `data/config/dashboard-layout.json` (`GET`/`PUT`/`DELETE /api/dashboard/layout`, owner only) so it follows you across devices. A widget that fails to load shows a small error card instead of breaking the page. The MUD plugin adds a widget with the active world and the last play-through. See docs/PLUGINS.md (Dashboard Widgets) and docs/DATA.md.
