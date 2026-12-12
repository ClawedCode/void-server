---
section: CI and tooling
---
- **Unit tests no longer fail on a busy machine** - Tests that asserted tight wall-clock limits now check the outcome instead: each regex-safety probe attempt's budget is injectable (`checkPatternSafety(source, flags, { timeoutMs })`) and the catastrophic-pattern test still proves the default budget cuts it off; health probes prove concurrency with a start barrier; audit tests wait on the new `audit.flush()` instead of sleeping; the secret scrubber's linear-time check uses a budget far from both a linear and a super-linear run
