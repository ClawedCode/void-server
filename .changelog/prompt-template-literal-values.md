---
section: Fixes
---
- **Prompt values are never read as templates** - Building a prompt used to substitute `{{name}}` tags found inside values already inserted, so a memory, a chat message or a variable's content containing `{{systemPrompt}}` or another variable name pulled that variable into the prompt. Values are now inserted exactly as they are. Also, a `{{name}}` with no value now renders as nothing instead of staying in the prompt as `{{name}}`, and a stored template with syntax errors fails to build with the error's line and column instead of sending raw tags to the model
