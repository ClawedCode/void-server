// The text tools this plugin registers through the `tools` capability (MCP names ascii_banner, ascii_box,
// ascii_decorate, ascii_chart; inline {{@ascii.box ...}}). All are pure: deterministic, no side effects,
// plain text out.
const { banner, MAX_TEXT: BANNER_MAX } = require('./banner')
const { box, STYLES: BOX_STYLES, ALIGNS, MAX_TEXT: BOX_MAX } = require('./box')
const { decorate, STYLES: DECORATE_STYLES, MAX_TEXT: DECORATE_MAX } = require('./decorate')
const { chart, TYPES, MAX_VALUES } = require('./chart')

const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

const TOOLS = [
  {
    name: 'banner',
    description: `Large block-letter banner text (a figlet-style font, 6 rows tall) as plain text. Letters, digits and common punctuation; at most ${BANNER_MAX} characters. Words wrap to fit width.`,
    inputSchema: schema({
      text: { type: 'string', maxLength: BANNER_MAX },
      width: { type: 'integer', minimum: 20, maximum: 200, default: 80 }
    }, ['text']),
    handler: banner
  },
  {
    name: 'box',
    description: 'Draws a border around text (single, double, rounded, heavy or ascii lines), with optional title, padding and alignment. Long lines wrap to fit width.',
    inputSchema: schema({
      text: { type: 'string', maxLength: BOX_MAX },
      style: { type: 'string', enum: BOX_STYLES, default: 'single' },
      padding: { type: 'integer', minimum: 0, maximum: 4, default: 1 },
      align: { type: 'string', enum: ALIGNS, default: 'left' },
      title: { type: 'string', maxLength: 60 },
      width: { type: 'integer', minimum: 10, maximum: 160, default: 80 }
    }, ['text']),
    handler: box
  },
  {
    name: 'decorate',
    description: 'Restyles letters with Unicode look-alike characters: bold, italic, script, fraktur, monospace, small caps or circled. These are different characters, not formatting: screen readers read them badly or not at all and search does not find them, so never use them for text people need to read or find.',
    inputSchema: schema({
      text: { type: 'string', maxLength: DECORATE_MAX },
      style: { type: 'string', enum: DECORATE_STYLES }
    }, ['text', 'style']),
    handler: decorate
  },
  {
    name: 'chart',
    description: `Text chart of a numeric series: horizontal bars with optional labels (at most ${MAX_VALUES.bar} values), a one-line sparkline or a small line plot (at most ${MAX_VALUES.line} values), never wider than width.`,
    inputSchema: schema({
      type: { type: 'string', enum: TYPES, default: 'bar' },
      values: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: MAX_VALUES.line },
      labels: { type: 'array', items: { type: 'string', maxLength: 20 }, maxItems: MAX_VALUES.bar },
      width: { type: 'integer', minimum: 10, maximum: 120, default: 40 },
      height: { type: 'integer', minimum: 3, maximum: 20, default: 8 }
    }, ['values']),
    handler: chart
  }
].map(tool => ({ ...tool, pure: true }))

module.exports = { TOOLS, banner, box, decorate, chart }
