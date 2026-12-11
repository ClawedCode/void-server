---
section: Fixes
---
- **New memories no longer overwrite existing ones** - Memory ids were `mem_<count+1>`, so after a delete (or when two memories were created at once) a new memory reused an id in use and silently replaced that memory. New memories now get a random id (`mem_<uuid>`) and are written with create-only semantics, so a taken id is a 409 instead of an overwrite. Existing `mem_NNN` ids keep working everywhere. Creating a memory while Neo4j is down now fails with 503 instead of reporting a memory that was never saved.
