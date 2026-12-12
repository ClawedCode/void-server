---
section: Changed
---
- **Plugins get `writeFileAtomic` and `withLock` on `ctx.lib`** - The crash-safe write (now for text or bytes, not only JSON) and the per-key lock that core already used are available to plugins and documented in docs/PLUGINS.md. The MUD, fine-tune and animation plugins drop their own copies: MUD's JSON store is now a thin adapter over the core helpers (its writes are fsynced like core's), and their status errors are core `HttpError`s. Stored files keep the same format.
