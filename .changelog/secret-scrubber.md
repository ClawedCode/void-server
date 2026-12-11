---
section: Security
---
- **Runtime secret scrubber** - `server/lib/scrub.js` redacts API keys (`sk-…`), JWTs, PEM private keys, GitHub tokens, AWS access key ids, `Authorization: Bearer` tokens, 12+ word BIP39 phrases and every value the server registers as secret (owner key, `ADMIN_TOKEN` and other credential env vars, AI provider keys, decrypted wallet values) as `[redacted:<kind>]`. It covers console output (and so the PM2 log files), the live log relay, the PM2 log stream on the Logs page, error responses and prompts sent to AI providers (prompts lose only registered secrets and key shapes; ordinary text is untouched)
