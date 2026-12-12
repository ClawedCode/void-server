---
section: Fixes
---
- **Setup no longer waits forever for Neo4j** - `setup.sh` and `setup.ps1` wait up to 3 minutes for the Neo4j container, then continue with a warning instead of hanging; the app starts without Neo4j and says so. Their closing summary names the next step (the Dashboard's Getting Started card and Settings > AI > Setup), and the setup and run scripts no longer list an Ollama address they did not start
- **First-run docs match the install** - The README quick start gains a "First Chat and First Memory" step and the Windows setup command. `docs/CHAT.md` and `docs/MEMORIES.md` no longer send you to ports 4480 and 4421 (the app is at 4420, the Neo4j Browser at 7474), and describe Neo4j as started by the setup script instead of a separate install
