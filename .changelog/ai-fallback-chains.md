---
section: Added
---
- **Retries and explicit fallback presets** - A call that fails with a transient error (rate or usage limit, overload, timeout, network) is retried on the same preset with exponential backoff and jitter (3 attempts, within 60 seconds). A preset can list fallback presets (Settings > AI > Presets > Settings step); if it still fails, or runs out of memory, they are tried in order. Auth, billing, refusal and truncation errors never fall back. Every hop is logged, recorded in the usage ledger (`fallbackFrom`) and returned to the caller (`servedBy`). Saving a preset checks that its fallbacks exist, don't loop back and that their models are offered by their providers (a list that can't be fetched is accepted with a warning)
