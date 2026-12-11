---
section: Changed
---
- **Plugin tree cleanup** - Removed unused per-plugin lockfiles, verify's unused `express` peer dependency and `.gitignore`, and `plugins/.gitkeep`; aligned verify's package version with its manifest; recompressed the plugin screenshots to WebP (about 45 KB total, was about 500 KB); moved finetune's fake trainer (used only with `VOID_FINETUNE_FAKE_TRAINER=1`) from `tests/` to `support/`
