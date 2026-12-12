---
section: Changed
---
- **Chat statuses come from the service, not the error text** - Sending a message, creating a branch and deleting a branch no longer pick their HTTP status by searching the error message for "not found" or "Cannot delete". The chat service throws an `HttpError` instead: 404 for a missing chat, template, branch or fork point, 400 for deleting the main branch, with the same messages as before. A failed generation whose provider error happened to contain "not found" (an unknown model, say) now answers 500 like every other generation failure instead of 404.
