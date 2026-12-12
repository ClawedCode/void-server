---
section: Changed
---
- **Smaller Chat, Federation and Plugin Manager pages** - The three pages are split into section components under `client/src/components/chat/`, `federation/` and `plugins/` with no change to behaviour. The AI sign-in terminal (xterm, about 330 KB) now loads only when a sign-in is started instead of with the Chat and Settings pages, and the form fields on these pages are now tied to their labels for screen readers.
