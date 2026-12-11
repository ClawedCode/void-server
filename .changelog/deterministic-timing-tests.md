---
section: CI and tooling
---
- **Unit tests no longer fail on a busy machine** - Tests that asserted tight wall-clock limits now check the outcome instead: the regex-safety probe budget is injectable (`checkPatternSafety(source, flags, { timeoutMs })`) and the catastrophic-pattern test still proves the default budget cuts it off; health probes prove concurrency with a start barrier; audit tests wait on the new `audit.flush()` instead of sleeping; linear-time checks for the injection detector and secret scrubber use budgets far from both a linear and a super-linear run
