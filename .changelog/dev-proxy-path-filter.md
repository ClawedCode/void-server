---
section: Fixes
---
- **Dev-mode API 404s** - In development, unknown `/api` and `/health` paths were forwarded to the Vite dev server (with the request's `Authorization` header) because the client proxy used an option the proxy library no longer reads; they now stay on the server. Unknown API paths answer a JSON 404 in every mode and for every method
