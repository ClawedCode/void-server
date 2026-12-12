---
section: Security
---
- **One error handler for every core router** - The features, system, media quality, media analysis, renders, policy, queues and client error routes no longer answer errors with their own handlers: they use the shared one (with their own 500 message, decode-failure 422 and extra fields where they had them), so their error messages and log lines are now scrubbed of secrets and the home directory, log lines name the request id, and a response that already started is ended instead of failing again. Statuses and response fields are unchanged.
