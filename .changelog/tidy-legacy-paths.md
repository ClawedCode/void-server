---
section: Changed
---
- **Tidier legacy paths** - The unused pre-v0.8 `config/prompts/templates.json` and `variables.json` are no longer tracked (defaults ship from `data_template/prompts/`; the legacy migration still moves a user's own copies). The pre-commit secrets allowlist now lives in a tracked `.githooks/secrets-allowlist.json`, with an optional untracked `config/secrets-allowlist.json` merged in. The Docker `HEALTHCHECK` now follows the `PORT` environment variable.
