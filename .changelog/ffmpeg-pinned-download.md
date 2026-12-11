---
section: Security
---
- **Pinned, verified ffmpeg download** - The ffmpeg auto-download now fetches pinned ffmpeg 9.1 builds for Linux, Windows and macOS (x64 and arm64) and refuses any archive whose SHA-256 does not match the publisher's checksum, instead of unpinned "latest" URLs with no checksum. Linux arm64 and macOS now also get ffprobe. Concurrent callers share one download, only https is followed, and only the ffmpeg and ffprobe entries are extracted. Other platforms download nothing and are asked to install ffmpeg (503). The verified-download code is shared with the Splash runtime.
