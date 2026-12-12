---
section: Changed
---
- **Audio pages call the server through `apiJson`** - The track library, mood list and editor, mood training and audio sharing pages now show the server's message in a toast when a request fails (saving a mood file, rating or feedback, applying a suggestion, deleting a track and so on), and the track library, mood list and audio sharing show what failed with a Retry button instead of an empty or endless-loading view. Lint now rejects a bare `fetch` in the audio components too
