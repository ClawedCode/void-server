---
section: Changed
---
- **The backup schedule starts and stops with the service, not the router** - `server/services/backup-service.js` now owns the shared instance (`getBackupService()`) and the boot and shutdown hooks (`start`, `stop`) that `server/routes/backup.js` used to export. The shutdown stops it with the other services. Nothing changes for users.
