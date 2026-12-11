---
section: Changed
---
- **Pages refresh from server events instead of polling** - Federation, Browsers (after a launch), Logs › Browser errors, Logs › Incidents, Settings › Jobs and the audio, render and image job views now update when the server announces a change over the owner-only socket (new events: `jobs:changed`, `browser:status`, `client-errors:recorded`) and catch up after a reconnect. What still polls (update check and progress, AI cooldowns, job next-run times, plugin pages) goes through `useVisibleRefetch`: no requests while the tab is hidden (one refetch on return), no overlapping calls, aborted on leaving the page, and slower retries while the server errors
- **Pages remember their tab and filters** - The Plugins tab, the IPFS tab and type filter, and the Memories category, scope and sort survive navigating away and back (per browser tab)
