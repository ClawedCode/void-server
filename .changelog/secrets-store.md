---
section: Added
---
- **Encrypted named secrets** - `data/secrets.json` (mode 0600) stores named secrets encrypted with AES-256-GCM, using the same key file and helpers as wallet seeds (`data/.secret-key`). `GET /api/secrets` lists metadata only, `PUT /api/secrets/:name` sets a value and `DELETE /api/secrets/:name` removes one; no route ever returns a value. Settings → General has a Secrets card to add, replace and delete them (values are write-only). Plugins that declare the new `secrets` capability get `ctx.services.secrets` (`get`, `set`, `delete`, `list`) scoped to `<plugin>/<name>`, so they cannot read core or other plugins' secrets. Values are registered with the scrubber when set or read, and set/delete are audited by name only
