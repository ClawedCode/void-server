// Text charts from a numeric series, never wider than `width`: horizontal bars (eighth-block precision, one
// row per value), a one-line sparkline and a small line plot with the range marked on its axis. A series
// longer than the space it has is averaged into buckets.
const { fail, checkArgs, string, integer, oneOf } = require('./args')

const TYPES = ['bar', 'sparkline', 'line']
const MAX_VALUES = { bar: 50, sparkline: 500, line: 500 }
const MAX_ABS = 1e12
const SPARKS = '▁▂▃▄▅▆▇█'
const EIGHTHS = ' ▏▎▍▌▋▊▉'

const len = (s) => [...s].length
const format = (v) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(4))))

// Averages the series into `count` buckets (unchanged when it already fits)
const resample = (values, count) => {
  if (values.length <= count) return values
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * values.length) / count)
    const to = Math.floor(((i + 1) * values.length) / count)
    const bucket = values.slice(from, to)
    return bucket.reduce((sum, v) => sum + v, 0) / bucket.length
  })
}

// 0..steps for each value, scaled to the series' own range (the middle step when the series is flat)
const levels = (values, steps) => {
  const min = Math.min(...values)
  const span = Math.max(...values) - min
  return values.map(v => (span === 0 ? Math.floor(steps / 2) : Math.round(((v - min) / span) * steps)))
}

const sparkline = (values, width) => levels(resample(values, width), SPARKS.length - 1).map(l => SPARKS[l]).join('')

const bars = (values, labels, width) => {
  if (values.some(v => v < 0)) fail('bar values cannot be negative')
  const labelWidth = labels ? Math.max(...labels.map(len)) : 0
  const valueText = values.map(format)
  const valueWidth = Math.max(...valueText.map(len))
  const prefix = labels ? labelWidth + 2 : 1 // "label │" or "│"
  const barWidth = width - prefix - 1 - valueWidth
  if (barWidth < 1) fail('width is too small for these labels and values')
  const max = Math.max(...values)
  return values.map((v, i) => {
    const eighths = max === 0 ? 0 : Math.round((v / max) * barWidth * 8)
    const bar = '█'.repeat(Math.floor(eighths / 8)) + (eighths % 8 ? EIGHTHS[eighths % 8] : '')
    const label = labels ? `${labels[i]}${' '.repeat(labelWidth - len(labels[i]))} ` : ''
    return `${label}│${bar}${' '.repeat(barWidth - len(bar))} ${valueText[i].padStart(valueWidth)}`
  }).join('\n')
}

const linePlot = (values, width, height) => {
  const top = format(Math.max(...values))
  const bottom = format(Math.min(...values))
  const gutter = Math.max(len(top), len(bottom))
  const columns = width - gutter - 2 // "<label> ┤"
  if (columns < 2) fail('width is too small for a line plot')
  const rows = levels(resample(values, columns), height - 1).map(l => height - 1 - l) // 0 is the top row
  const grid = Array.from({ length: height }, () => Array(rows.length).fill(' '))
  rows.forEach((row, col) => {
    grid[row][col] = '•'
    // Join a jump from the previous point with a vertical stroke in this column
    const prev = col > 0 ? rows[col - 1] : row
    for (let r = Math.min(prev, row) + 1; r < Math.max(prev, row); r++) grid[r][col] = '│'
  })
  const label = (r) => (r === 0 ? top : r === height - 1 ? bottom : '')
  return [
    ...grid.map((cells, r) => `${label(r).padStart(gutter)} ${label(r) ? '┤' : '│'}${cells.join('')}`.trimEnd()),
    `${' '.repeat(gutter)} └${'─'.repeat(rows.length)}`
  ].join('\n')
}

const chart = (args = {}) => {
  checkArgs(args, ['type', 'values', 'labels', 'width', 'height'])
  const type = oneOf(args.type, 'type', TYPES, 'bar')
  const { values } = args
  if (!Array.isArray(values) || !values.length || values.some(v => typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_ABS)) {
    fail(`values must be a non-empty array of numbers (each at most ${MAX_ABS} in size)`)
  }
  if (values.length > MAX_VALUES[type]) fail(`a ${type} chart takes at most ${MAX_VALUES[type]} values`)
  const width = integer(args.width, 'width', { min: 10, max: 120, fallback: 40 })
  const height = integer(args.height, 'height', { min: 3, max: 20, fallback: 8 })
  let labels = null
  if (args.labels !== undefined) {
    if (type !== 'bar') fail('labels are only used by bar charts')
    if (!Array.isArray(args.labels) || args.labels.length !== values.length) fail('labels must be an array with one label per value')
    labels = args.labels.map((l, i) => string(typeof l === 'number' ? String(l) : l, `labels[${i}]`, { max: 20 }).replace(/[\u0000-\u001f\u007f]/g, ' '))
  }
  if (type === 'sparkline') return sparkline(values, width)
  if (type === 'line') return linePlot(values, width, height)
  return bars(values, labels, width)
}

module.exports = { chart, TYPES, MAX_VALUES }
