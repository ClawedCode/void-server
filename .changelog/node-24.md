---
section: Breaking Changes
---
- **Node 22 or newer required; CI and the Docker image move to Node 24** - Node 20 is past end of life. `engines.node` is now `>=22`, the Docker image and the e2e mock image build on Node 24 (the main image pinned to Debian bookworm so its apt packages keep resolving), and PR checks run on Node 24. `npm run test:unit` drops its one-file-at-a-time path for Node 20/21 and always runs every test file in one parallel `node --test`. On Node 22, and Node 24 before 24.18, that runner has a known bug that can fail a random file with "Unable to deserialize cloned data"; the script prints a note on those versions
