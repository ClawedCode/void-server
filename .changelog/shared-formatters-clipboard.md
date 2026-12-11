---
section: Changed
---
- **Shared formatters and copy button** - Byte, date, duration and relative-time formatting now live in one `utils/format.js` instead of a dozen local copies, and every "copy to clipboard" action goes through one `copyText()` helper (with a new UI-kit `CopyButton`). Screens keep their wording; a copy the browser refuses now shows an error toast instead of failing silently.
