---
section: CI and tooling
---
- **Deterministic fine-tune and MUD queue tests** - The fine-tune restart test waits for the reattached trainer to report a new step instead of sleeping, and process-exit checks wait for the launcher to go instead of checking once; the MUD queue's stop() test proves an abandoned result is never written without a fixed wait
