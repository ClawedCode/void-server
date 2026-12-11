---
section: Changed
---
- **Pages load on demand** - Each routed page is its own chunk, so the first download is about a third of its old size. A page that fails to download is retried once; if the server has meanwhile been updated to a new build, the page reloads once to pick it up (a session guard prevents reload loops), otherwise an error panel offers a retry
