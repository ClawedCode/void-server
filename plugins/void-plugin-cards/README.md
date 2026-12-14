# void-plugin-cards

Neutral text cards for void-server: pick a template, write the text (inline text tool calls included), check the live preview and render a PNG at a fixed size. Renders are kept on the server, listed on the page and downloadable.

## Templates

| Template | Fields |
|----------|--------|
| Quote | Quote (required, up to 1000 characters), author, source |
| Title | Kicker, title (required), subtitle |
| Stat | Value (required), label (required), note |
| List | Title, items (required, one per line, at most 10) |
| Code snippet | Title, code (required, up to 4000 characters and 40 lines, monospace), caption |

Each template has a **light** and a **dark** variant. The styling is the plugin's own neutral palette (off-white or near-black, greys, system fonts), independent of the app's theme, so a card looks the same whatever theme the owner uses. Text size steps down as the text gets longer; code and tool output (banners, boxes, charts) are sized so their longest line fits the card.

Sizes: **square** 1080×1080, **portrait** 1080×1350, **landscape** 1920×1080.

## Inline text tools

Any field can call a pure text tool inline, for example a box, a sparkline or a banner from the [ASCII plugin](../void-plugin-ascii/README.md#text-tools):

```
Quarterly builds {{@ascii.chart type=sparkline values=[3, 5, 4, 8]}}
{{@ascii.box style=double text="Ship it"}}
```

Values are double-quoted strings (`\"`, `\\`, `\n` and `\t` escapes), numbers, `true`/`false`, bare words or flat lists such as `[1, 2, 3]`. A call that does not parse, names an unknown tool or fails shows a visible `[@name: reason]` marker in the preview and is listed under it; the card cannot be rendered until it is fixed. At most 16 tool calls run per card. Tool output is inserted as text (never expanded again) and shown in monospace. See [Inline tool calls](../../docs/PLUGINS.md#inline-tool-calls) for the full rules.

The page lists the inline tools that are available. With the ASCII plugin disabled there are none, and calls show `unknown inline tool`.

## How it renders

The server fills the template with the expanded text, HTML-escaped, into a self-contained page (inline CSS, system fonts, a Content-Security-Policy that allows no scripts and no loads), and renders it with the shared sandboxed renderer (the `render` capability: headless Chromium with every network request blocked). The page's preview shows the same HTML in a sandboxed iframe without scripts. When Chromium is not installed, rendering answers 503 and the preview still works.

## API

All routes are owner-only, under `/api/cards` (or `/api` plus the mount path):

| Route | Description |
|-------|-------------|
| `GET /templates` | Templates with their fields, themes, sizes and the inline tools available |
| `POST /preview` | `{ template, theme, size, fields }` → `{ html, errors }` (120 a minute) |
| `POST /renders` | Renders and saves the card → `201 { render }`; `422` with `errors` when an inline call failed (20 a minute) |
| `GET /renders` | Saved renders, newest first |
| `GET /renders/:id/png` | The PNG, as a download |
| `DELETE /renders/:id` | Deletes the PNG and its record |

Rendering and deleting are recorded in the audit log as `plugin.cards.render.create` and `plugin.cards.render.delete` (ids, template, theme, size, bytes, tool call count; never the text).

## On the plugin bus

Other plugins can make a card through the plugin bus ([PLUGINS.md](../../docs/PLUGINS.md#plugin-bus-bus-capability)) by declaring `cards.render` in their manifest's `bus.requests`; the [Live Code plugin](../void-plugin-livecode/README.md#chat-and-other-plugins) does, for quote cards of approved suggestions.

- Input: `{ template, theme?, size?, fields }`, checked by the bus against the schema in `manifest.json` and then by the same template checks as the page. Output: `{ id, template, theme, size, width, height, bytes, createdAt }`.
- Text from another plugin is not yours: every field is set literally, so `{{@...}}` inline tool calls in it are shown, never run.
- At most 10 bus renders a minute (429 past that), on top of the bus's own limits.
- The render is saved with the others, with `requestedBy` naming the plugin that asked, and shows on the page as "from <plugin>". The owner action behind it is audited by that plugin.

The code is `server/bus.js`.

## Data

`data/void-plugin-cards/renders/<id>.png` and `<id>.json` (template, theme, size, the owner's text as typed, bytes, sha256, time, and `requestedBy` for a card another plugin asked for). At most 500 renders are kept; delete some to render more. See [DATA.md](../../docs/DATA.md#cards-plugin-datavoid-plugin-cards).

## License

MIT
