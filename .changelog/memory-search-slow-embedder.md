---
section: Fixes
---
- **Memory search no longer hangs on a slow embedding model** - A search (and chat memory recall) waited without limit for the query embedding, and after a restart for the probe that sizes the vector index, so an Ollama that was loading the model or busy with another one stalled it for as long as that took, and a request the model server dropped made the search answer 500. Each wait is now limited to 10 seconds: the search goes on with full-text matching only and reports `embedding-unavailable`, as it does when the model is unreachable, and the index is sized from the stored embeddings or by a later search
