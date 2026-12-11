---
section: Added
---
- **Soundtrack analysis** - `GET /api/audio/library/:trackId/analysis` turns a track's rendered audio (`data/audio/library/<id>.wav`, or another format when ffmpeg is installed) into per-frame level, peak, waveform and six-band energy for audio-reactive visuals, cached by file hash under `data/audio/analysis/`. The track detail page has an Analysis panel that draws it. WAV parsing and the FFT are plain JS; the format is in docs/DATA.md.
