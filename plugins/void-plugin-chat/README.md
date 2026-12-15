# Peer Chat (void-plugin-chat)

Direct messages between your server and its federation peers. Each message is sealed to the peer's server key and signed with yours, sent straight to the peer (or through the relay hub when the peer has no address and is on the relay now), and kept on both servers. Design: [ADR 0031](../../docs/decisions/0031-federation-chat-plugin.md).

It is quiet on purpose: no read receipts, typing indicators, presence, unread counts, nav badges, notifications or sounds. A conversation is there when you look.

## Using it

1. Open **Peer Chat** in the sidebar and turn it on. Until you do, your server refuses every chat message.
2. **Peers** lists your federation peers. Verified and trusted peers can take part; allow any other peer by hand (an allow holds for the key the peer has now), or switch **Who can take part** to *Only peers I allow*. Block a peer here to stop its chat messages without blocking it on the Federation page. A relay-only peer cannot be verified, because its key came from the relay hub: allow it only if you know who runs it.
3. **Conversations**: pick a peer that can take part and write. The peer's server must have peer chat on and accept you as well; otherwise the message is kept as *not delivered* with the reason, and **Send again** retries it with the same id (the peer keeps it once). *Delivered to their server* appears only when the peer's server answered with a reply sealed and signed for that message; an answer that cannot be verified shows *Not confirmed* (it may have arrived) with **Send again**.
4. A received message is plain text. If it looks like it was written to steer a model, the page says so. **Save as memory** keeps one message as a memory (source `federation`, tagged `peer-chat` and the peer's server ID, with the peer and time in its context); nothing is saved or given to a model otherwise.
5. **Delete** removes this server's copy of a conversation. The peer keeps its own; memories you saved stay.

Messages you write are refused when they look like they hold a secret (an API key, a token, a seed phrase).

## Limits

| What | Default | Range |
|------|---------|-------|
| Longest message (characters) | 2000 | 100-8000 (**Settings**) |
| Messages a peer may send in an hour | 30 | 1-200 (**Settings**) |
| Messages a peer may send in a minute | 6 | fixed |
| Messages you may send in a minute | 30 | fixed |
| Messages per conversation | 2000 | fixed: delete the conversation to go on |
| Conversations | 200 | fixed |

The per-peer counts are kept in memory and start again on a restart.

## Routes

All owner-only, under `/api/peer-chat` (the mount path can change):

| Method | Path | What |
|--------|------|------|
| GET | `/status` | Settings, this server's ID and name, whether federation is on, limits |
| PUT | `/settings` | `{ enabled?, inbound?: 'verified' \| 'allowlist', maxChars?, perHour? }` |
| GET | `/peers` | Federation peers (not blocked) with `allowed`, `reason`, `explicitAllow`, `blocked` |
| PUT | `/peers/:serverId` | `{ allow?, block? }` |
| GET | `/conversations` | Summaries, newest first |
| GET | `/conversations/:serverId` | One conversation and its peer's state |
| DELETE | `/conversations/:serverId` | Delete this server's copy |
| POST | `/conversations/:serverId/messages` | `{ text }`: keep and send (201 with the message and its delivery status) |
| POST | `/conversations/:serverId/messages/:id/retry` | Send a failed message again |
| POST | `/conversations/:serverId/messages/:id/memory` | `{ memoryId }`: record that you saved it as a memory |

Audited as `plugin.chat.settings.update`, `peer.update`, `message.send`, `message.retry`, `message.save-memory` and `conversation.delete`, with ids, lengths, statuses and changed keys, never message text.

Between servers it registers one kind with the `federation` capability, `message` (`{ id, text }`), and answers `{ received: true }` or refuses with a code: `not-accepted` (chat off, blocked or not allowed, in the same words), `invalid`, `too-long`, `rate-limited`, `full`. Core seals the answer for the sender. Lengths are counted in characters (code points), as the page counts them; 8000 characters of any script fit in the capability's 32 KiB payload.

## Data

`data/void-plugin-chat/`, every file written atomically and owner-only (0600):

| Path | Contents |
|------|----------|
| `settings.json` | `enabled`, `inbound`, `maxChars`, `perHour`, and `peers`: per server ID an `allow` (`publicKey`, `at`) and/or `block` (`at`) |
| `conversations/<serverId>.json` | `serverId`, `peerName` (the peer's advertised name when last seen), `createdAt`, `messages` |

A message is `id`, `dir` (`in` or `out`), `text` (cleaned: no control, bidirectional or invisible characters), `at` (when this server kept it) and, by direction: `sentAt` (the time sealed into the message), `transport` (`direct` or `relay`), `verified`, `signals` (injection signal codes) and `memoryId` for received messages; `status` (`sending`, `sent`, `failed`), `transport`, `deliveredAt`, `code` and `error` for yours.
