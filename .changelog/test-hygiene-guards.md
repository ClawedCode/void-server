---
section: CI and tooling
---
- **Test runs must leave the checkout clean** - `npm run test:unit` and the Cucumber scripts (now run through `scripts/test-e2e.js`) fail and list the files when a run creates, modifies, deletes or reverts a file in the git checkout; files you had already edited are only flagged if the run changes them. Does nothing outside a git checkout. The stale E2E reports that were still tracked are no longer in git (`tests/e2e/reports/` is ignored)
- **Test code refuses a real Neo4j** - `scripts/lib/test-neo4j-guard.js` lets test code connect only to the test instance (`bolt://localhost:4432`) or a URI named in `VOID_TEST_NEO4J_URI`; `scripts/seed-test-data.js` uses it and now defaults to the test instance instead of `bolt://localhost:7687`
- **Fake embedder for unit tests** - `tests/unit/helpers/fake-embedder.js` gives deterministic hashed bag-of-words embeddings through the real embedding service, so tests cover vector search ranking and memory embeddings without Ollama
