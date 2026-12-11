---
section: Fixes
---
- **Jobs show the server's time zone** - `GET /api/jobs` returns `timeZone`, and Settings → Jobs names it. When the server and the browser are in different zones (a PM2 daemon or container running in UTC, for example), it warns that schedules such as `0 0 * * *` fire at that time in the server's zone. Set `TZ` in the server's environment to change it
