---
section: Fixes
---
- **One error path for every route** - Route errors all go through the JSON error handler. The AI settings, chat, prompt run, owner sign-in/password and audit routes now answer an error that carries a status (a 400 or 404, for example) with that status instead of always 500, and still show the scrubbed message of an unexpected error. The handler also removes the home directory from messages, keeps a corrupt `ai-providers.json`'s `CONFIG_CORRUPT` code everywhere, and ends a stream (such as a server-sent event response) that fails after it started instead of leaving it hanging. Plugins can keep using `ctx.lib.asyncRoute`, which is now optional.
