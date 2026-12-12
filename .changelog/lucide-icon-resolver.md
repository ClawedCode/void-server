---
section: Changed
---
- **Smaller app bundle: icons load on demand** - The sidebar, command palette, icon picker and plugin manager no longer pull the whole lucide icon set into the main bundle (entry chunk 957 KB to 403 KB, 277 KB to 131 KB gzipped). Icons the app names up front are bundled; any other icon a plugin names loads on first use, showing the Box icon until it arrives or when lucide has no icon of that name
