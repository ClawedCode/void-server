---
section: Fixes
---
- **Plugin nav icons no longer pull lucide's whole icon map** - The icons plugin manifests name for their nav entries and items (in-tree and user-installed plugins) are now imported statically at build time, so the sidebar no longer fetches the 221 kB icon-map chunk on every page load; a name lucide does not know is reported as a build warning and still renders as a box at runtime. The icon picker no longer offers names lucide lacks (`cube`, `tool`, `magic`) or lists icons twice, and offers `wand-sparkles` in place of the deprecated `wand-2`.
