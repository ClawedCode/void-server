// Pure helpers of the Cards page (no React), tested in tests/client-lib.test.js.

// The text a template starts with, so the preview is never empty; one entry per template field, in order
export const SAMPLES = {
  quote: {
    quote: 'Make it work, make it right, make it fast.',
    author: 'A common saying',
    source: '',
  },
  title: {
    kicker: 'Notes',
    title: 'Text cards from plain text',
    subtitle: 'Pick a template, write, render. {{@ascii.decorate style=italic text="Done."}}',
  },
  stat: {
    value: '42',
    label: 'Days without a failed build',
    note: '{{@ascii.chart type=sparkline values=[3, 5, 4, 6, 8, 7, 9] width=20}}',
  },
  list: {
    title: 'Before you ship',
    items: 'Write the tests first\nRead the diff once more\n{{@ascii.box style=rounded text="Then ship it"}}',
  },
  code: {
    title: 'Sum of a list',
    code: 'const sum = (xs) => xs.reduce((a, b) => a + b, 0)\n\nsum([1, 2, 3]) // 6',
    caption: 'Plain JavaScript',
  },
};

export const samplesFor = template => ({ ...(SAMPLES[template] || {}) });

export const renderLabel = ({ template, theme, size }) => `${template} · ${theme} · ${size}`;

// How far the full-size card is scaled down to fit a frame `frameWidth` pixels wide (never up)
export const previewScale = (frameWidth, cardWidth) => Math.min(1, Math.max(0, frameWidth) / cardWidth);
