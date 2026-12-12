---
section: Fixes
---
- **Plugin pages follow their mount path** - Plugin pages now get their API path from the host (`usePluginApi()` from `@void/contexts/PluginContext`), so moving a plugin to another mount path no longer breaks the Animation, Discord, Fine-tune and MUD pages. Their separate toast-on-error request wrappers are replaced by the one core helper, with the same error toasts. Plugins that hardcode their API path work as before. The "Client Rebuild Required" and no-interface plugin pages now show the plugin's configured title instead of its package name.
