---
section: Fixes
---
- **Plugin update no longer deletes the plugin when the download fails** - The update used to remove the installed plugin before downloading the new release, so a failed download, extraction or scan left no plugin at all. The new version is now installed beside the live one and swapped in only on success, keeping the plugin's `data/` directory
