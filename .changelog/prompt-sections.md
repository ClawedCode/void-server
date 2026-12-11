---
section: Fixes
---
- **Chat prompts keep history on its own lines** - A list section such as `{{#chatHistory}}{{.}}\n{{/chatHistory}}` now renders its body once per item, so the last history line no longer runs straight into `User:`. Values inserted into sections are also taken literally: a memory or message containing `$&` or `$1` is no longer mangled
