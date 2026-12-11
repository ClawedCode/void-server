---
section: Security
---
- **Hidden-content scan for plugins and PRs** - `server/lib/content-scan.js` looks for what a reviewer reading code would miss. Unicode direction overrides that make code read differently than it runs, and symlinks pointing outside the tree, are errors. Zero-width and other invisible characters (emoji joiners excepted), long base64 or hex runs, unexpected binaries and submodules are warnings. Plugin install and update scan the code before it reaches the plugins directory: errors refuse the install and warnings are logged and shown in the plugin manager. PR Checks runs `scripts/scan-diff.js` on what the PR adds (`npm run scan`, also `--tree <dir>` and `--tracked`)
