---
section: Added
---
- **UI kit** - Shared, accessible components in `client/src/components/ui` (Modal, ConfirmDialog with a promise-returning `confirm()`, Tabs, CustomSelect, MultiSelect, PageHeader, StatsCard, EmptyState, Spinner, DiffViewer, ErrorBoundary, ConnectionStatus, MobileDrawer), catalogued in its README. Settings, prompt history, the mobile restart button and the server log footer use them; every routed page now sits in an error boundary with a retry instead of blanking the app. Lint bans the browser's `confirm` in client code
