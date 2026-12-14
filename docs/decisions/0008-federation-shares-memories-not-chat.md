# 0008. Federation shares memories between servers, not chat

**Status:** Accepted. Amended by [0031](0031-federation-chat-plugin.md): person-to-person messages arrive as an optional core plugin (peer chat) on a plugin capability; the core federation API stays about peers and memories.

## Context

Server-to-server federation could carry user-to-user messaging as well as memories. The owner asked for a federation-only approach that keeps void-server focused on AI memory.

## Decision

- Federation is server-to-server: identity, peer discovery and trust, and memory (and audio) export, import and sync between instances.
- Person-to-person messaging is out of scope for void-server; a federation chat plugin remains only an idea in the roadmap.

## Consequences

- No user chat complexity (presence, delivery, moderation) in the core; the federation API is about peers and memories.
- Imported memories are untrusted input: they wait for review in the memory inbox and reach chat only wrapped as data ([AI-SAFETY.md](../AI-SAFETY.md)).

Sources: `PLAN.md` (former "Why Not Full Chat Integration?"), [FEDERATION.md](../FEDERATION.md).
