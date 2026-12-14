# void-plugin-livecode

A live-coding studio for streams. This first part is the audience input: viewers send short suggestions from a public page, and nothing they send is used until you, the operator, approve it. Approved suggestions line up in an approved list (for the parts that come later: models that write code, look at the result and narrate) and the latest one shows on a read-only overlay you add to OBS.

## Running a session

1. Open **Live Code** in the sidebar, give the session a title and press **Open session**. Suggestions start **closed**.
2. Copy the **Audience page** address (`<server>/livecode/join`) to your viewers and switch **Suggestions open** on when you are ready.
3. Copy the **OBS overlay** address (`<server>/livecode/obs#<token>`) into an OBS *Browser* source. The overlay shows the session title and the latest approved suggestion on a transparent page; it is hidden while there is nothing to show.
4. Suggestions arrive under **Pending** with the checks that flagged them (see below). For each one: **Approve**, **Edit** then **Approve edited**, **Reject**, or **Block** the person who sent it. **Clear** drops every pending suggestion.
5. **Rotate overlay token** if the overlay address leaked; the old address stops working at once and you paste the new one into OBS.
6. **Close session** when you are done. The audience page and the overlay stop answering at once; pending suggestions stay until you clear them, and a new session starts with suggestions closed, a new overlay token and an empty overlay.

The page updates live as suggestions arrive. The audience and overlay pages are served by the server itself: open them on the server's own address and port (the Vite dev server does not serve them).

## What viewers can do

Only while a session is live:

| Route (under `/api/livecode`) | Without the owner key | Limits |
|---|---|---|
| `GET /audience/status` | Session title and whether suggestions are open; issues the submitter cookie | 60 a minute per address |
| `POST /audience/suggestions` `{ text, name? }` | Stores one suggestion as pending, only while suggestions are open | 5 a minute per address, 60 a minute for everyone together; 8 KB body; text 1-280 characters, name up to 32; 200 pending at most |
| `GET /obs/state` with `X-Livecode-Token: <token>` | Session title and the latest approved suggestion (text, name, time) | 120 a minute per address |

With no live session all three answer 404; suggestions answer 403 while closed or from a blocked submitter, and the overlay answers 403 without the current token. Every other route of the plugin needs the owner key. The three routes are opened by exact path and method in the core owner gate, only for this plugin as shipped in `plugins/` (see [SECURITY.md](../../docs/SECURITY.md#live-code-plugin)).

Suggestions are untrusted: the untrusted-input sanitizer's prompt-injection checks run on what was sent and their codes (`ignore-instructions`, `reveal-secrets`, `invisible-chars`, ...) show on the pending item; control, bidirectional and zero-width characters are removed, whitespace is collapsed and secret-shaped strings (API keys, tokens) are redacted before anything is stored. A suggestion reaches no model, renderer or stream until you approve it, and the overlay never shows pending or rejected suggestions.

## Blocking

Each browser gets a submitter id in an HttpOnly cookie the server issues and signs, so ids cannot be chosen or forged. **Block** refuses that id from then on and removes its pending suggestions. To keep clearing cookies from undoing a block, a block also refuses ids issued *after* it from the same address (kept only as a keyed hash); people on that address who already had their own id are not affected. Blocked submitters are listed on the page with **Unblock**.

## The approved list

Approved suggestions go to the plugin's time-slotted queue `approved` (one slot a minute), visible to the owner under Settings › Jobs › Queues and through `GET /api/livecode/approved`. Each item's payload is `{ text, name, signals, sessionId, edited, submittedAt, approvedAt }`. The plugin's own server code reads it through `server/approved.js`:

```javascript
const { createApprovedList } = require('./approved')
const approved = createApprovedList(ctx.services.queue)
for (const item of await approved.due()) {   // items whose slot has come
  await approved.start(item.id)
  // ... act on item.payload.text ...
  await approved.complete(item.id)           // or approved.fail(item.id, err)
}
```

`add(suggestion)` and `list()` complete the API. The queue is opened on first use.

## Chat and other plugins

The plugin shares what is happening with the rest of void-server, through two capabilities ([PLUGINS.md](../../docs/PLUGINS.md#chat-context-chatcontext-capability)):

- **Chat context** (`chatContext`). While a session is live, every chat turn gets a short block: the session title, whether suggestions are open, how many wait, and the five latest approved suggestions of this session with who sent them. Without a live session it adds nothing. Approved suggestions are still audience text, so chat sends the block as plugin-provided untrusted data; pending and rejected suggestions never go to chat. Turn it off on **Plugins › Connections**.
- **Plugin bus** (`bus`). Opening a session emits `session-opened` (`{ sessionId, title, openedAt }`) to plugins that subscribe; the [Discord plugin](../void-plugin-discord/README.md#live-code-announcements) can announce it. Each approved item has a **Card** button that asks the [Cards plugin](../void-plugin-cards/README.md#on-the-plugin-bus) (`cards.render`) for a landscape quote card of the suggestion and its sender; the card shows on the Cards page. Without the Cards plugin the button answers that it is not loaded.

| Route | What |
|-------|------|
| `POST /api/livecode/approved/:id/card` | A quote card of an approved suggestion through `cards.render` → `201 { card }` (owner only) |

The code is `server/connections.js`.

## Data

`data/void-plugin-livecode/state.json` (session, pending suggestions, blocks) and `keys.json` (the key that signs submitter cookies and hashes addresses), both 0600; the approved list is `data/queues/void-plugin-livecode/approved.json`. See [DATA.md](../../docs/DATA.md#live-code-plugin-datavoid-plugin-livecode).

## Audit

`plugin.livecode.session.open`, `session.close`, `submissions.update` (`open`), `token.rotate`, `suggestion.approve` (`edited`, signal codes), `suggestion.reject`, `suggestion.clear` (count), `submitter.block` (removed count), `submitter.unblock` and `approved.card` (the card id). Ids and switches only: never suggestion text, titles or tokens.
