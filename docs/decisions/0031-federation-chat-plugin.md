# 0031. Peer chat is a plugin on a sealed-message capability, without engagement mechanics

**Status:** Accepted. Amends [ADR 0008](0008-federation-shares-memories-not-chat.md): core federation still carries only identity, peers, memories and audio; person-to-person messages arrive as an optional plugin.

## Context

[ADR 0008](0008-federation-shares-memories-not-chat.md) kept person-to-person messaging out of void-server and left a federation chat plugin as an idea ([#295](https://github.com/ClawedCode/void-server/issues/295)). Owners who run servers for each other still want to say something to the person behind a peer without leaving the network: a question about a memory they shared, a note before a sync. The manifesto sets the terms: *meaningful transmissions matter more than engagement metrics*, every participant is sovereign, and nothing central decides who may talk.

What the code already had: every server holds an Ed25519 identity key; `FederationService.sendSecureMessage` encrypted a message to a peer's key with `nacl.box` (both keys converted to X25519 with `ed2curve`), signed the ciphertext, and `/api/federation/message` opened it (known peer, signature against the key on record, not blocked, at most 5 minutes old, once). Plugins had no way to use it: no capability reached federation, and [ADR 0004](0004-plugin-capabilities.md) forbids a plugin from loading core code. The relay hub carried no peer-to-peer requests, because it names senders and reports keys on its own word.

## Decision

**A narrow `federation` capability lets a plugin send and receive its own sealed messages.**

- `ctx.services.federation` offers `send(serverId, kind, payload)`, `onMessage(kind, handler)`, `peers()`, `identity()` and `enabled()`. A message is `{ type: 'plugin_message', plugin: <short name>, kind, payload }` inside the existing sealed envelope, so a plugin talks only to the plugin of the same short name on the other server, and only through kinds that plugin registered (at most 10).
- Core seals and opens; the plugin never touches keys. The receiving server opens the envelope with the same checks as before (`server/services/federation/secure-message.js`, now shared), then hands the payload to the handler with `from` (server ID, advertised name, trust level, verified, public key, transport) taken from the peer record whose key verified the signature, never from the payload.
- Bounds: payloads are JSON objects of at most 32 KiB, replies at most 8 KiB, handlers have 10 s. A handler's 4xx reaches the sender with its message and code; anything else is reported as `<plugin>.<kind> failed` and logged by code. Unknown and blocked peers never reach a handler; which of the remaining peers to hear from is the plugin's policy, because the capability cannot know it.
- `peers()` shows a plugin names, trust, keys and whether a peer is reached directly or through the relay, never addresses, health or the owner's notes. `identity()` and `peers()` read nothing while the federation feature is off, so a plugin cannot start federation the owner switched off.

**The relay carries sealed plugin messages, and nothing else new.** A peer with no reachable address that is on the relay now gets the same envelope as relay message `sealed_message`. The hub cannot read it (encrypted to the recipient) or forge it (signed by the sender, checked against the key on record), and the receiver refuses an envelope whose sealed sender differs from the sender the hub names. Only `plugin_message` opens this way: memory and audio requests keep their own relay gate. What remains the hub's word is the key of a peer first seen there, which is why such a peer cannot be verified and peer chat asks the owner to allow it by hand.

**Encryption is end to end between servers with the keys that exist.** Every message is encrypted to the peer's server key and signed with this server's: nothing is sent signed-only, and a peer without a key on record cannot be written to. There is no forward secrecy: anyone who later obtains a server's identity key (`data/federation/identity.json`) and recorded the traffic can read it. History is stored in plain JSON under `data/`, like every other owner file. Building a ratchet would mean new cryptography, which this project does not invent.

**Peer chat (`void-plugin-chat`) is a core plugin built on it, and is quiet by design.**

- Off until the owner turns it on; while off, every chat message is refused. On, it takes part only with peers at `verified` or `trusted` (the same bar as `FEDERATION_REQUIRE_VERIFIED_PEERS`), plus peers the owner allows by hand; an allow is bound to the peer's key at that moment. The owner can restrict it to allowed peers only, and block a peer in chat. The owner can write only to peers who could write back. A refusal tells the sender the same thing whether chat is off, it is blocked or not allowed.
- Size and rate: messages up to the owner's limit (2000 characters by default, 100-8000), at most 6 a minute and 30 an hour per peer by default; a conversation keeps 2000 messages and the server 200 conversations, then asks the owner to delete one.
- No engagement mechanics: no read receipts, typing indicators, presence or online status, unread counts or nav badges, notifications or sounds. A message the peer's server accepted says "delivered to their server", which is a transport fact, not a read receipt. A received message updates the open page through an owner-only socket event carrying the peer's server ID only.
- Received text is untrusted: control, bidirectional and invisible characters are removed, injection signals from the sanitizer are recorded and shown, and the page renders it as plain text (no markdown, HTML or links). It is never given to a model, to chat context or to memory. The owner may save one message as a memory with one click: it is written through the core memory API with source `federation` (so it is someone else's words: wrapped as untrusted data when a model reads it, never exported as this server's own), tagged with the peer's server ID and with the peer and time in its context.
- The owner's own messages are refused when the secret scrubber sees a key, token or seed phrase in them.
- History lives in `data/void-plugin-chat/` through the plugin's data directory, one file per peer (0600); deleting a conversation deletes this server's copy, the peer keeps its own.

## Consequences

- Plugins can build federated features (chat here; later, perhaps, shared rooms or collaborative sessions) without core routes per feature, and every such message is sealed, signed, bounded, attributable to a peer and visible in the manifest's capability list.
- A plugin with the `federation` capability speaks for the server: peers see its messages as signed by this server's identity. Installing a user plugin that declares it is a trust decision, shown as a badge like `checkout` or `ai`.
- Two servers that both lack a public address can now exchange plugin messages through the relay, which they could not do before; memory and audio sync between them still cannot.
- Delivery is synchronous: a message the peer's server cannot take now is kept as failed with the reason and can be sent again by hand. There is no outbox, retry queue or store-and-forward, so nothing is delivered behind the owner's back.
- The relay path depends on the hub routing `relay:message` envelopes addressed with `to`, the protocol the relay client used before its peer-to-peer senders were removed. Against a hub that no longer routes them a relay-only peer's message fails with the hub's answer.

Sources: [#295](https://github.com/ClawedCode/void-server/issues/295), [PLUGINS.md](../PLUGINS.md#federation-messages-federation-capability), [FEDERATION.md](../FEDERATION.md#plugin-messages), [SECURITY.md](../SECURITY.md#plugin-federation-messages-and-peer-chat), `server/services/plugin-api/plugin-federation.js`, `server/services/federation/secure-message.js`, [void-plugin-chat](../../plugins/void-plugin-chat/README.md).
