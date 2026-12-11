---
section: Changed
---
- **Fewer re-renders from server logs** - Server log lines no longer re-render every component that uses the WebSocket context; only the logs viewer updates, and the context value is memoized.
