---
section: Changed
---
- **Audio routes answer like the rest of the API** - The mood, library and training routes under `/api/audio` answer `{ success: true, ... }` and fail with `{ success: false, error }` (same statuses and messages as before) instead of a bare `{ error }`. `GET /api/audio/library/:trackId` now answers `{ success, track }` rather than the bare track; the Audio pages are updated with it. If you call it from a script, read `.track`. The 400 from `POST /api/audio/training/analyze` with no rated tracks no longer carries a separate `message` field.
