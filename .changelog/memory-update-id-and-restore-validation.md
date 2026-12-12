---
section: Fixes
---
- **A memory update can no longer overwrite another memory** - `PUT /api/memories/:id` copied an `id` from the request body, so a body naming a different memory wrote over that one. The path id is now the only id written; a body id that does not match it is a 400. (Creating a memory with a taken id was already a 409, never an overwrite.)
- **Backup restore rejects a non-string `fileName` with 400** - `POST /api/backup/restore` with a number, array or object as `fileName` crashed the route with a 500; it now answers 400 `fileName must be a string`.
- **Ritual signing answers 404 for an unknown wallet** - `POST /wallet/api/wallet/sign-ritual` answered 400 when no wallet holds the public key, where `/sign` and the other wallet routes answer 404; it now answers 404 too.
- **Backup e2e health check matches the route** - The "Run health check" scenario expected `success: true` even with Neo4j down; it now checks the route's real answer (`success` equal to `healthy`, stats when healthy, the reason when not).
- **Animation plugin uses the core error handler** - Its routes had a handwritten error handler; they now mount the core one, exposed to plugins as `ctx.lib.createErrorHandler`, with the same statuses, the same "Animation request failed" for a 500 and the same line, origin, reasons and errors fields, plus the core secret scrubbing of error messages.
