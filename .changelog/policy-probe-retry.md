---
section: Fixes
---
- **Output policy pattern check** - The regex timing probe (Settings › Policy) is retried up to three times, and a pattern is rejected as catastrophic only when every attempt times out, so a busy server no longer rejects safe patterns such as `[a-z]+@[a-z]+\.com`
