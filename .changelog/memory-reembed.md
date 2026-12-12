---
section: Added
---
- **Re-embed memories after an embedding model change** - Memories › Hygiene has a Re-embed button for the memories a model with a new vector size left out of vector search (`POST /api/memories/hygiene/reembed`). It runs in batches with live progress and a Cancel button, saves a batch only when the model answered for all of it, resumes where it stopped on the next run, runs once at a time and reports an unreachable model instead of changing anything. The UI kit gains a `ProgressBar`
- **Contributor reputation follows activity** - Voting on, citing or attributing a federated memory now re-scores it and updates the reputation and tier of the contributors that shared it; reputation and quality scores no longer fail on the integer counts Neo4j returns
