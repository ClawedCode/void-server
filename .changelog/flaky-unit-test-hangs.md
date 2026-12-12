---
section: Fixes
---
- **Unit test runs can no longer hang** - `npm run test:unit` gives every test a 2-minute limit and ends each test file's process when its tests finish, even if a server or timer was left open. A failure now fails the run by name instead of hanging it until CI cancels the job. The feature routes test that caused this closed its server only after removing a directory that an audit write was still filling. It now closes the server, waits for audit writes and then removes the directory, in one hook.
- **Live server logs miss no newly created log file** - Following the PM2 log file no longer relies on `fs.watchFile`. That function only reported changes after its own first check, which ran in the background, so a log file created before that check finished was never followed.
- **Fine-tune jobs created in the same millisecond keep their queue order** - Each job now gets a strictly later `createdAt` than the one before, so the queue no longer starts the second job first.
