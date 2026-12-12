---
section: CI and tooling
---
- **Plugin contract test** - Every in-tree plugin is now checked against the documented manifest schema (name, version, capabilities, entries, navigation) and loaded through the real plugin loader into a temp data root, so a broken manifest or entry fails the unit tests
