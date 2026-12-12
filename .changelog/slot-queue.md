---
section: Added
---
- **Time-slotted queues for plugins** - A new `queue` plugin capability gives a plugin its own queues of sequenced work (renders, imports): items with a time keep it, the others take the next free slot, and failed runs are retried with exponential backoff up to a set number of attempts. Queues live in `data/queues/<plugin>/<name>.json`. **Settings → Jobs → Queues** lists them, and the owner can drag untimed items into a new order (or move them with the earlier/later buttons), retry failed items and remove items through the owner-only `/api/queues` routes. The list is the reusable `SlotQueueList` UI kit component. See docs/PLUGINS.md.
