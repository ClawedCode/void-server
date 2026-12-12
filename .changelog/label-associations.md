---
section: Fixes
---
- **Form labels name their fields** - 67 labels across the browser profile, template, variable, memory maintenance and Neo4j settings, snapshot, IPFS, wallet, audio, logs, ASCII and verify pages now point at their inputs with `htmlFor`, so screen readers announce each field and clicking a label focuses it. Captions over read-only values or groups of controls became plain text or name their group, and the preset Fallbacks caption no longer wraps the list's buttons in a label. A unit guard fails on any new label that names no control
