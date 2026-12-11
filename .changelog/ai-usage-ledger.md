---
section: Added
---
- **AI usage ledger** - Every AI call appends one line to `data/ai/usage.jsonl`: time, preset, backend, harness, model, feature (chat, prompt, audio, plugin, test), plugin name, input and output tokens, cost when the backend reports one, duration, outcome and error kind. Prompt and reply text are never recorded. `GET /api/ai/usage?from=&to=&groupBy=preset|backend|feature|plugin|day` returns totals, and the new Settings > AI > Usage tab shows them for a date range next to the current cooldowns
