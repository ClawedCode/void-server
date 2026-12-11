// 0-100 quality score from a handful of sampled frames: start at 100, subtract penalties for
// black/white, frozen, colourless, dim or washed-out output, add small bonuses, clamp to 0..100.
const { assertFrames, round } = require('./frame')
const { analyzeFrame, consecutiveDiffs, isNearBlack, isNearWhite } = require('./frame-checks')

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0)
const percent = (ratio) => `${Math.round(ratio * 100)}%`

// A consecutive pair of samples is frozen when they are practically identical
const FROZEN_DIFFERENCE = 0.5

const scoreFrames = (frames) => {
  assertFrames(frames)
  const stats = frames.map(analyzeFrame)
  const diffs = consecutiveDiffs(frames)
  const metrics = {
    blackWhiteRatio: round(stats.filter(s => isNearBlack(s) || isNearWhite(s)).length / stats.length),
    frozenRatio: diffs.length ? round(diffs.filter(d => d.meanAbsoluteDifference < FROZEN_DIFFERENCE).length / diffs.length) : 1,
    hueDiversity: round(mean(stats.map(s => s.hueDiversity))),
    saturation: round(mean(stats.map(s => s.saturation))),
    motion: round(mean(diffs.map(d => d.meanAbsoluteDifference))),
    brightnessRange: round(mean(stats.map(s => s.p99 - s.p10))),
    meanLuminance: round(mean(stats.map(s => s.meanLuminance)))
  }
  return { ...computeQualityScore(metrics), metrics }
}

const computeQualityScore = (m) => {
  let score = 100
  const issues = []
  const penalize = (points, issue) => { score -= points; issues.push(issue) }

  if (m.blackWhiteRatio > 0.5) penalize(80, `${percent(m.blackWhiteRatio)} of frames are almost entirely black or white: the output is mostly empty`)
  else if (m.blackWhiteRatio > 0.2) penalize(40, `${percent(m.blackWhiteRatio)} of frames are almost entirely black or white`)
  else if (m.blackWhiteRatio > 0) penalize(15, 'Some frames are almost entirely black or white')

  if (m.frozenRatio > 0.8) penalize(50, `The picture is frozen across ${percent(m.frozenRatio)} of the samples: it is effectively a still image`)
  else if (m.frozenRatio > 0.5) penalize(25, `The picture is frozen across ${percent(m.frozenRatio)} of the samples`)
  else if (m.motion < 1) penalize(10, 'Motion is very subtle and may read as a still image')

  if (m.hueDiversity < 2) penalize(20, 'Very little colour variety (fewer than 2 distinct hues)')
  else if (m.hueDiversity < 4) penalize(10, 'Limited colour variety (fewer than 4 distinct hues)')

  if (m.saturation < 0.08) penalize(15, 'Nearly greyscale: colours are washed out')

  if (m.meanLuminance < 30) penalize(10, 'Very dim overall: details are hard to see')
  else if (m.meanLuminance > 220) penalize(10, 'Very bright overall: the image looks washed out')

  if (m.hueDiversity >= 8) score += 5
  if (m.motion >= 2 && m.motion <= 40) score += 5
  if (m.brightnessRange >= 120) score += 5

  return { score: Math.max(0, Math.min(100, score)), issues }
}

module.exports = { scoreFrames, computeQualityScore }
