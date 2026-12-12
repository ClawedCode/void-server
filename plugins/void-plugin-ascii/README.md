# void-plugin-ascii

ASCII text generator plugin for void-server. Generates block letter ASCII art with optional terminal-style box framing, and registers four text tools (banner, box, decorate, chart) that MCP clients can call and other plugins can use inline.

![ASCII Text Generator](screenshot.webp)

## Features

- **Block Letter Generation**: Convert text to ANSI Shadow style ASCII art
- **Terminal Box Framing**: Optional decorative box with customizable width
- **Header Customization**: Add protocol headers and cat emojis
- **Copy & Download**: One-click copy to clipboard or download as .txt file
- **Character Reference**: Quick-click character buttons

## Text Tools

The plugin registers these tools through the `tools` capability (see [PLUGINS.md](../../docs/PLUGINS.md#capabilities)). MCP clients connected over HTTP see them as `ascii_banner`, `ascii_box`, `ascii_decorate` and `ascii_chart` ([MCP.md](../../docs/MCP.md#plugin-tools)). They are registered as **pure text tools**: deterministic, without side effects, plain text out. That is what lets other plugins call them inline from owner text as `{{@ascii.box style=double text="hello"}}` (see [Inline tool calls](../../docs/PLUGINS.md#inline-tool-calls)); the cards plugin does.

| Tool | Arguments | Output |
|------|-----------|--------|
| `banner` | `text` (at most 40 characters, at most 4 lines), `width` (20-200, default 80) | Block letters in the bundled font (`font/ansi-shadow.json`, the same font as the page), 6 rows per line. Words wrap to fit `width`; a word wider than that is split between letters. Letters are upper-cased; characters the font lacks are refused and listed. |
| `box` | `text` (at most 4000 characters), `style` (`single`, `double`, `rounded`, `heavy`, `ascii`; default `single`), `padding` (0-4, default 1), `align` (`left`, `center`, `right`), `title` (at most 60 characters, set into the top border), `width` (10-160, default 80) | The text in a border, as narrow as the content allows. Lines wrap at spaces to fit `width`; at most 100 lines. Tabs become two spaces and control characters are dropped. Widths count code points, so wide characters (CJK, most emoji) push the right border out of line. |
| `decorate` | `text` (at most 500 characters), `style` (`bold`, `italic`, `script`, `fraktur`, `monospace`, `smallcaps`, `circled`) | Letters (and digits, where Unicode has them) swapped for look-alike Unicode characters; anything else is kept. **Not accessible:** these are different characters, not formatting, so screen readers read them out oddly or skip them and search does not find them. Use them for decoration, never for text people need to read or find. |
| `chart` | `values` (numbers, each at most 10^12 in size), `type` (`bar`, `sparkline`, `line`; default `bar`), `labels` (bar charts only, one per value, at most 20 characters each), `width` (10-120, default 40), `height` (line plots, 3-20, default 8) | `bar`: one row per value (at most 50, none negative), bars scaled to the largest value with eighth-block precision, the value at the end. `sparkline`: one line of `▁`-`█`. `line`: a plot with the maximum and minimum marked on its axis. Sparklines and line plots take up to 500 values and average them into the width when there are more. No line is wider than `width`. |

Every tool refuses unknown arguments, wrong types and out-of-range values with a message that says what is allowed; the same input always gives the same output.

## Supported Characters

- Letters: A-Z (case insensitive)
- Numbers: 0-9
- Punctuation: `_`, `-`, `.`, `:`, `/`, `!`, `?`, `@`, `#`, `$`, `%`, `^`, `&`, `*`, `(`, `)`, `+`, `=`, `[`, `]`, `{`, `}`, `|`, `\`, `'`, `"`, `,`, `<`, `>`, `~`, `` ` ``, `;`, space

## Installation

The plugin ships with void-server (`plugins/void-plugin-ascii`); enable or disable it on the **Plugins** page. Disabling it also removes its text tools from MCP and from inline calls.

## Configuration

Default mount path: `/ascii`

Navigation appears as a standalone item (no section grouping).

## Usage

1. Enter text in the input field
2. Optionally enable terminal box framing
3. Customize header text and cat emoji
4. Adjust box width as needed
5. Copy output or download as text file

## License

MIT
