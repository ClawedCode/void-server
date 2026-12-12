---
section: Fixes
---
- **Verify page never shows a stale "Signature Valid"** - An invalid base58 character (such as `0`, `O` or `l`) or a key the browser rejects is now an "invalid" result instead of an unhandled error, the result clears as soon as any field changes, and an older verification finishing late can no longer overwrite a newer one. The verify and ASCII generator logic moved into unit-tested `client/lib/` modules, with a test that every block-font glyph has rows of equal width.
